"use client";

import { useState, type FormEvent } from "react";

// After a saved application the applicant gets rickrolled.
const RICKROLL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

type State = { kind: "idle" } | { kind: "sending" } | { kind: "sent" } | { kind: "error"; message: string };

export default function ApplyForm() {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [fileName, setFileName] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setState({ kind: "sending" });
    try {
      const response = await fetch("/api/careers", { method: "POST", body: new FormData(event.currentTarget) });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? `Could not send it (${response.status}).`);
      setState({ kind: "sent" });
      window.location.assign(RICKROLL);
    } catch (error) {
      setState({ kind: "error", message: error instanceof Error ? error.message : "Could not send it." });
    }
  }

  if (state.kind === "sent") {
    return (
      <p className="careers-sent" role="status">
        Thanks, we got your application. We will get back to you.
      </p>
    );
  }

  return (
    <form className="careers-form" onSubmit={submit}>
      <label className="careers-field">
        <span>What is the most impressive thing you have built?</span>
        <textarea name="built" required maxLength={10000} rows={8} placeholder="What it is, what you did, and a link if there is one." />
      </label>

      <label className="careers-field">
        <span>Your CV</span>
        <span className="careers-drop">
          <input
            type="file"
            name="cv"
            required
            accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            onChange={(event) => setFileName(event.target.files?.[0]?.name ?? "")}
          />
          <strong>{fileName || "Choose a file or drop it here"}</strong>
          <small>PDF or Word, up to 4 MB</small>
        </span>
      </label>

      {state.kind === "error" && (
        <p className="careers-error" role="alert">
          {state.message}
        </p>
      )}

      <button className="pro-btn" type="submit" disabled={state.kind === "sending"}>
        {state.kind === "sending" ? "Sending…" : "Submit"}
      </button>
    </form>
  );
}
