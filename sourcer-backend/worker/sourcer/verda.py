"""Client for Verda managed inference (https://docs.verda.com/inference/): chat completions over
the OpenAI-compatible API at https://inference.verda.com/v1. Python stdlib only.

Requests are streamed: a request without streaming is cut off after 60 seconds, a streamed one
may run for 20 minutes, and reasoning models need the time. The key comes from
VERDA_INFERENCE_API_KEY and is never logged or put into an error message.
"""
from __future__ import annotations

import json
import logging
import os
import random
import time
import urllib.error
import urllib.request

log = logging.getLogger("sourcer.verda")

DEFAULT_BASE = "https://inference.verda.com"
# Used when VERDA_INFERENCE_MODEL is unset: the first of these that the project has enabled.
PREFERRED_MODELS = ("deepseek-4-1-flash-1017", "glm-5-4", "kimi-k3-1-pro")
RETRY_STATUS = (429, 500, 502, 503, 504)


class VerdaError(Exception):
    """A request failed for good. `status` is the HTTP status (None for transport errors),
    `code` the API's error code, e.g. invalid_api_key, subscription_required."""

    def __init__(self, text, status=None, code=""):
        super().__init__(text)
        self.status, self.code = status, code


class Reply:
    def __init__(self, content, reasoning, usage, model, finish_reason):
        self.content, self.reasoning, self.model, self.finish_reason = content, reasoning, model, finish_reason
        self.input_tokens = int((usage or {}).get("prompt_tokens") or 0)
        self.output_tokens = int((usage or {}).get("completion_tokens") or 0)


def _error(e: urllib.error.HTTPError) -> VerdaError:
    raw = e.read().decode(errors="replace")[:600]
    code, message = "", raw
    try:
        err = json.loads(raw).get("error") or {}
        code, message = str(err.get("code") or ""), str(err.get("message") or raw)
    except (ValueError, AttributeError):
        pass
    if e.code == 402:
        message = message or "inference is paused: the project balance is too low"
    return VerdaError(f"HTTP {e.code} {code}: {message[:300]}".strip(), e.code, code)


class Verda:
    def __init__(self, key=None, base=None, model=None, timeout=900.0):
        self._key = (key or os.environ.get("VERDA_INFERENCE_API_KEY") or "").strip()
        if not self._key:
            raise ValueError("no inference key: set VERDA_INFERENCE_API_KEY")
        self.base = (base or os.environ.get("VERDA_INFERENCE_BASE_URL") or DEFAULT_BASE).rstrip("/")
        self.model = (model or os.environ.get("VERDA_INFERENCE_MODEL") or "").strip()
        self.timeout = timeout

    def __repr__(self):
        return f"Verda(base={self.base!r}, model={self.model!r})"

    def _request(self, path, body=None):
        headers = {"Authorization": f"Bearer {self._key}", "Accept": "text/event-stream" if body else "application/json"}
        data = None
        if body is not None:
            data = json.dumps(body, separators=(",", ":")).encode()
            headers["Content-Type"] = "application/json"
        return urllib.request.Request(f"{self.base}/v1/{path}", data=data, headers=headers,
                                      method="POST" if body is not None else "GET")

    def models(self) -> list[str]:
        """Model ids the project may call."""
        try:
            with urllib.request.urlopen(self._request("models"), timeout=30) as r:
                return [m["id"] for m in json.load(r).get("data", []) if m.get("id")]
        except urllib.error.HTTPError as e:
            raise _error(e) from None
        except (urllib.error.URLError, TimeoutError, ConnectionError, ValueError) as e:
            raise VerdaError(f"{type(e).__name__}: {getattr(e, 'reason', e)}") from None

    def pick_model(self) -> str:
        """The configured model, or the first enabled one of PREFERRED_MODELS (then any enabled one)."""
        if self.model:
            return self.model
        enabled = self.models()
        if not enabled:
            raise VerdaError("no model is enabled for this project: enable one under Inference > Models", 403,
                             "subscription_required")
        self.model = next((m for m in PREFERRED_MODELS if m in enabled), enabled[0])
        return self.model

    def chat(self, messages, *, max_tokens=16000, json_mode=True, reasoning_effort=None, retries=4,
             temperature=None) -> Reply:
        """One chat completion. Retries rate limits and server errors with backoff."""
        body = {"model": self.pick_model(), "messages": messages, "max_tokens": max_tokens, "stream": True,
                "stream_options": {"include_usage": True}}
        if json_mode:
            body["response_format"] = {"type": "json_object"}
        if reasoning_effort:
            body["reasoning_effort"] = reasoning_effort
        if temperature is not None:
            body["temperature"] = temperature
        for attempt in range(retries + 1):
            wait = min(2 ** attempt, 30) + random.random()
            try:
                return self._stream(body)
            except urllib.error.HTTPError as e:
                err = _error(e)
                if e.code not in RETRY_STATUS or attempt == retries:
                    raise err from None
                try:
                    wait = max(wait, float(e.headers.get("Retry-After") or 0))
                except ValueError:
                    pass
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                err = VerdaError(f"{type(e).__name__}: {getattr(e, 'reason', e)}")
                if attempt == retries:
                    raise err from None
            log.warning("inference request failed (%s), retry %d/%d in %.0f s", err, attempt + 1, retries, wait)
            time.sleep(wait)
        raise AssertionError("unreachable")

    def _stream(self, body) -> Reply:
        content, reasoning, usage, model, finish = [], [], None, body["model"], None
        with urllib.request.urlopen(self._request("chat/completions", body), timeout=self.timeout) as r:
            for raw in r:
                line = raw.decode(errors="replace").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    chunk = json.loads(data)
                except ValueError:
                    continue
                if chunk.get("error"):
                    err = chunk["error"]
                    raise VerdaError(f"stream error {err.get('code', '')}: {str(err.get('message', ''))[:300]}",
                                     None, str(err.get("code") or ""))
                usage = chunk.get("usage") or usage
                model = chunk.get("model") or model
                for choice in chunk.get("choices") or []:
                    delta = choice.get("delta") or {}
                    if delta.get("content"):
                        content.append(delta["content"])
                    if delta.get("reasoning_content"):
                        reasoning.append(delta["reasoning_content"])
                    finish = choice.get("finish_reason") or finish
        return Reply("".join(content), "".join(reasoning), usage, model, finish)
