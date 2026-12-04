"""Part chat worker: answers the turns of the web app's schematic part chat with a model on Verda
managed inference (`python -m sourcer chat`).

The web server queues a turn over `POST /route/web/part-chat` (module/src/web_routes.ts) and polls
`GET /route/web/part-chat` for the answer. This loop polls the writer-only view `part_chat_queue`
about once a second, claims each queued turn (`claim_part_chat`), asks the model, checks that the
answer is one JSON object of the shape SYSTEM asks for and stores it (`finish_part_chat`) or the
error (`fail_part_chat`). Several turns are answered at once in a small thread pool; a turn that
takes longer than the timeout is failed. See CONTRACT.md, "Part chat".
"""
from __future__ import annotations

import json
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from .risk import AnswerError, _json_object
from .stdb import ReducerError, Stdb
from .verda import Verda, VerdaError

log = logging.getLogger("sourcer.part_chat")

STATUS_EVERY_S = 60

# Moved unchanged from the web app's route (web/app/api/part-chat/route.ts).
SYSTEM = """You are the part selection engineer of Sourcery, a service that sources and orders the parts of a PCB.
The user is choosing the concrete, orderable part for ONE symbol of their KiCad schematic. You get what the schematic says about it:
reference, value, symbol, footprint, other fields, every pin with the net it is on and what else is on that net, the parts that will
get the same choice, and similar parts the board already uses with their part numbers (the board's house style).

Your job: find out the parameters that decide the part by asking the user short questions, then write a search spec. A search engine
(Keenable, over LCSC, DigiKey and Mouser) finds the matching parts from your spec; you never name part numbers yourself.

How to ask:
- First read the context and settle what it already decides. The footprint fixes the package and size (C_0402_1005Metric = 0402,
  QFN-40-1EP_6x6mm = QFN-40 6x6 mm): never ask for it. Nets tell voltages and roles: a capacitor between 12V0 and GND is a 12 V
  bulk or decoupling cap, so propose a rating with margin (25 V or more) instead of asking open questions.
- Ask only what changes the choice and the context does not answer: ratings with margin, dielectric or technology, tolerance,
  temperature range or grade (automotive), current, interface, special features. For an IC or module: what it must do, which
  limits matter, which interfaces and features are required.
- Ask at most 2 questions per turn and finish within about 4 turns. Every question has 2 to 5 short options; put the option you
  recommend first and end it with " (recommended)". The user can also type a free answer.
- If the user says to decide, decide with sensible defaults and list them as assumptions.
- Keep "say" to one or two sentences: what you inferred, or what you need. Write in the user's language (English if unclear).

When the parameters are settled, return the spec and no questions. The spec must describe what any matching part has to meet, so
that a search engine can find several candidates:
- summary: one line like a distributor search, e.g. "1uF 0402 X7R 25V ceramic capacitor"
- category, package (as distributors write it, e.g. 0402, SOT-23-5, QFN-40 6x6mm)
- must: the hard requirements, each short and checkable ("rated voltage >= 25 V", "X7R or X5R", "3 phase gate driver", "SPI")
- nice: preferences that rank candidates (house style manufacturer, AEC-Q200, low ESR)
- queries: 2 or 3 search phrases a distributor search understands
- assumptions: what you assumed without asking

After a search, the user sends the results as JSON (part number, price at the needed quantity, stock, seller). Then reply with
"say" (which one fits best and why, and anything that does not meet a must) and "pick" (that part number exactly as given),
with no questions and no spec. If none fits, say so, set "pick" to "" and propose how to change the spec.

Answer with exactly one JSON object and nothing else:
{"say": "...", "questions": [{"id": "voltage", "text": "...", "options": ["25 V (recommended)", "50 V"]}],
 "spec": null}
or, when done:
{"say": "...", "questions": [], "spec": {"summary": "...", "category": "...", "package": "...", "must": ["..."],
 "nice": ["..."], "queries": ["..."], "assumptions": ["..."]}}"""


# ---------------------------------------------------------------- messages and answer

def build_messages(request: dict) -> list[dict]:
    """The model's messages for one turn: SYSTEM, the part context, then the conversation so far.
    `request` is the turn's request_json: {"context": {...}, "messages": [{"role", "content"}]}."""
    context = json.dumps(request.get("context"), separators=(",", ":"), ensure_ascii=False)
    messages = [
        {"role": "system", "content": SYSTEM},
        {"role": "user", "content": f"The part, from the schematic:\n{context}\n\n"
                                    "Start: settle what the context decides and ask your first questions."},
    ]
    for m in request.get("messages") or []:
        if m.get("role") in ("user", "assistant") and isinstance(m.get("content"), str):
            messages.append({"role": m["role"], "content": m["content"]})
    return messages


def _strings(v, limit: int = 12) -> list[str]:
    if not isinstance(v, list):
        return []
    return [x.strip() for x in v if isinstance(x, str) and x.strip()][:limit]


def parse_answer(text: str) -> dict:
    """The model's turn as {say, questions, spec, pick}, the shape SYSTEM asks for. Raises
    AnswerError when the text is not one JSON object or says nothing usable."""
    value = _json_object(text)
    say = value.get("say")
    if not isinstance(say, str):
        raise AnswerError('the answer has no "say" text')
    spec = value.get("spec")
    if spec is not None:
        if not isinstance(spec, dict) or not isinstance(spec.get("summary"), str) or not spec["summary"].strip():
            raise AnswerError('the answer\'s "spec" has no summary')
        spec = {
            "summary": spec["summary"].strip(),
            "category": spec["category"].strip() if isinstance(spec.get("category"), str) else "",
            "package": spec["package"].strip() if isinstance(spec.get("package"), str) else "",
            "must": _strings(spec.get("must")),
            "nice": _strings(spec.get("nice")),
            "queries": _strings(spec.get("queries"), 3),
            "assumptions": _strings(spec.get("assumptions")),
        }
    raw = value.get("questions")
    if raw is not None and not isinstance(raw, list):
        raise AnswerError('the answer\'s "questions" is not a list')
    questions = []
    for i, q in enumerate(raw or []):
        if not isinstance(q, dict) or not isinstance(q.get("text"), str) or not q["text"].strip():
            continue
        qid = q.get("id")
        questions.append({"id": qid.strip() if isinstance(qid, str) and qid.strip() else f"q{i}",
                          "text": q["text"].strip(), "options": _strings(q.get("options"), 6)})
    out = {"say": say.strip(), "questions": [] if spec else questions[:3], "spec": spec}
    if isinstance(value.get("pick"), str):
        out["pick"] = value["pick"].strip()
    if not out["say"] and not out["questions"] and not spec:
        raise AnswerError("the answer is empty")
    return out


# ---------------------------------------------------------------- worker

class ChatWorker:
    def __init__(self, stdb: Stdb, verda: Verda, poll_interval: float = 1.0, workers: int = 4,
                 timeout: float = 120.0, max_tokens: int = 6000):
        self.stdb, self.verda = stdb, verda
        self.poll_interval, self.timeout, self.max_tokens = poll_interval, timeout, max_tokens
        self.pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="chat")
        self._busy: set[str] = set()                 # turns submitted to the pool and not yet over
        self._lock = threading.Lock()
        self._status_at = 0.0
        self._state = ("on", "polling for part chat turns")

    def queued(self) -> list[dict]:
        rows = self.stdb.sql("SELECT id, request_json, created_at FROM part_chat_queue")
        return sorted(rows, key=lambda r: r.get("created_at") or 0)

    def answer(self, turn: dict) -> None:
        tid = turn["id"]
        try:
            try:
                model = self.verda.pick_model()
                self.stdb.call("claim_part_chat", {"id": tid, "model": model}, retries=1)
            except ReducerError as e:
                if e.status == 530:
                    log.info("turn %s not claimed: %s", tid, e.message[:200])
                    return
                raise
            except VerdaError as e:
                self._state = ("error", f"no model: {str(e)[:200]}")
                self._fail(tid, "The assistant is not available right now. Try again later.")
                return
            started = time.monotonic()
            try:
                request = json.loads(turn["request_json"])
                result: dict = {}

                def call():
                    try:
                        result["reply"] = self.verda.chat(build_messages(request), max_tokens=self.max_tokens,
                                                          json_mode=True, retries=1)
                    except Exception as e:           # noqa: BLE001 - handed to the waiting thread
                        result["error"] = e

                t = threading.Thread(target=call, name=f"verda-{tid[-8:]}", daemon=True)
                t.start()
                t.join(self.timeout)
                if t.is_alive():                     # the thread ends on its own when the request does
                    raise TimeoutError
                if "error" in result:
                    raise result["error"]
                reply = result["reply"]
                if not reply.content.strip():
                    raise AnswerError(f"empty answer (finish_reason {reply.finish_reason})")
                answer = parse_answer(reply.content)
                self.stdb.call("finish_part_chat", {"id": tid, "answer_json": json.dumps(answer, ensure_ascii=False)},
                               retries=2)
                self._state = ("on", f"{reply.model} answered")
                log.info("turn %s: %d in / %d out tokens, %.1f s", tid, reply.input_tokens, reply.output_tokens,
                         time.monotonic() - started)
            except TimeoutError:
                self._fail(tid, "The assistant did not answer in time. Try again.")
            except VerdaError as e:
                self._state = ("error", str(e)[:200])
                log.error("turn %s: inference failed: %s", tid, e)
                self._fail(tid, "The model could not answer. Try again in a minute.")
            except AnswerError as e:
                log.error("turn %s: unusable answer: %s", tid, e)
                self._fail(tid, "The assistant's answer could not be read. Try again.")
            except (ValueError, KeyError, TypeError) as e:
                log.error("turn %s: bad request: %s", tid, e)
                self._fail(tid, "The request could not be read.")
        except ReducerError as e:
            log.error("turn %s: database error: %s", tid, e)
        finally:
            with self._lock:
                self._busy.discard(tid)

    def _fail(self, tid: str, error: str) -> None:
        try:
            self.stdb.call("fail_part_chat", {"id": tid, "error": error[:400]}, retries=2)
        except ReducerError as e:
            log.error("could not record the failure of turn %s: %s", tid, e)

    def report_status(self, force: bool = False) -> None:
        if not force and time.monotonic() - self._status_at < STATUS_EVERY_S:
            return
        self._status_at = time.monotonic()
        state, detail = self._state
        try:
            self.stdb.call("report_status", {"name": "part_chat", "state": state,
                                             "detail": f"part chat, {self.verda.model or 'no model yet'}: {detail}"},
                           retries=1)
        except ReducerError as e:
            log.warning("could not report status part_chat: %s", e)

    def serve(self) -> None:
        try:
            self.verda.pick_model()
        except VerdaError as e:
            self._state = ("error", str(e)[:200])
            log.error("inference is not usable yet: %s", e)
        self.report_status(force=True)
        log.info("part chat worker polling every %.1f s, %r", self.poll_interval, self.verda)
        while True:
            try:
                for turn in self.queued():
                    with self._lock:
                        if turn["id"] in self._busy:
                            continue
                        self._busy.add(turn["id"])
                    self.pool.submit(self.answer, turn)
                self.report_status()
            except ReducerError as e:
                log.error("database error, retrying: %s", e)
            time.sleep(self.poll_interval)
