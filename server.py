"""Lightweight web server for the Job-Hunting Agent frontend.

Uses Python's standard library plus the existing project dependencies.
Never exposes your API_KEY to the browser.

Run:  uv run server.py
Open: http://127.0.0.1:8000
"""
from __future__ import annotations

import csv
import json
import mimetypes
import os
import re
import sys
import traceback
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

from dotenv import load_dotenv
from openai import OpenAI

import tools

ROOT = Path(__file__).resolve().parent
STATIC_DIR = ROOT / "static"
PROFILE_PATH = ROOT / "profile.md"
APPLICATIONS_DIR = ROOT / "applications"
TRACKER_PATH = APPLICATIONS_DIR / "tracker.csv"

HOST = "127.0.0.1"
PORT = int(os.environ.get("PORT", "8000"))

ALLOWED_STATUSES = {"draft", "reviewed", "applied", "skipped"}
FILENAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]*\.md$")
SLUG_RE = re.compile(r"[^a-z0-9]+")

DEFAULT_RULES = """You help the user find a job. Read their profile, search for openings, and pick the best match.
Draft one short, honest letter (under 150 words) for it and save it with save_application.
Use only facts from the profile. Never invent skills or experience.
Prefer jobs at the user's level. Say clearly if the job asks for more than they have.
Finish with: the job you chose, its link, why it fits, and what is missing. Mention himalayas.app as the source."""


def load_rules() -> str:
    """Read RULES from agent.py without triggering agent.py's module-level client init."""
    agent_path = ROOT / "agent.py"
    if not agent_path.exists():
        return DEFAULT_RULES
    source = agent_path.read_text(encoding="utf-8")
    match = re.search(r'RULES\s*=\s*"""(.*?)"""', source, re.DOTALL)
    return match.group(1).strip() if match else DEFAULT_RULES


def slugify_application(company: str, job_title: str) -> str:
    return SLUG_RE.sub("-", f"{company} {job_title}".lower()).strip("-")[:80]


def get_runtime_config() -> dict:
    load_dotenv(ROOT / ".env", override=True)
    api_key = os.environ.get("API_KEY", "").strip()
    base_url = os.environ.get("BASE_URL", "").strip()
    model = os.environ.get("MODEL", "").strip()
    configured = bool(api_key and api_key != "paste-your-key-here" and base_url and model)

    provider = "Custom"
    if "openrouter.ai" in base_url:
        provider = "OpenRouter"
    elif "groq.com" in base_url:
        provider = "Groq"
    elif "openai.com" in base_url:
        provider = "OpenAI"

    # Extract country filter from tools.py for display
    tools_src = (ROOT / "tools.py").read_text(encoding="utf-8") if (ROOT / "tools.py").exists() else ""
    country_match = re.search(r'"country"\s*:\s*"([A-Z]{2})"', tools_src)
    country = country_match.group(1) if country_match else "PK"

    return {
        "configured": configured,
        "provider": provider,
        "model": model or "not configured",
        "country": country,
        "source": "himalayas.app",
        "max_steps": 8,
    }


def read_tracker_rows() -> list[dict]:
    if not TRACKER_PATH.exists():
        return []
    rows = []
    with TRACKER_PATH.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            company = (row.get("company") or "").strip()
            job = (row.get("job") or "").strip()
            if not company and not job:
                continue
            filename = f"{slugify_application(company, job)}.md"
            rows.append({
                "date": (row.get("date") or "").strip(),
                "company": company,
                "job": job,
                "url": (row.get("url") or "").strip(),
                "status": (row.get("status") or "draft").strip().lower(),
                "filename": filename,
            })
    return rows


def write_tracker_rows(rows: list[dict]) -> None:
    APPLICATIONS_DIR.mkdir(exist_ok=True)
    with TRACKER_PATH.open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["date", "company", "job", "url", "status"])
        for r in rows:
            writer.writerow([r["date"], r["company"], r["job"], r["url"], r["status"]])


def list_applications() -> list[dict]:
    rows = read_tracker_rows()
    seen_files = set()
    items = []

    for r in reversed(rows):
        fname = r["filename"]
        seen_files.add(fname)
        md_path = (APPLICATIONS_DIR / fname).resolve()
        letter = ""
        if md_path.parent == APPLICATIONS_DIR.resolve() and md_path.exists():
            letter = md_path.read_text(encoding="utf-8")
        word_count = len(letter.split()) if letter.strip() else 0
        items.append({**r, "letter": letter, "word_count": word_count})

    # Include any stray .md files in applications/ not listed in tracker.csv
    if APPLICATIONS_DIR.exists():
        for md_file in sorted(APPLICATIONS_DIR.glob("*.md")):
            if md_file.name in seen_files:
                continue
            letter = md_file.read_text(encoding="utf-8")
            items.append({
                "date": "",
                "company": md_file.stem.replace("-", " ").title(),
                "job": "Saved Draft",
                "url": "",
                "status": "draft",
                "filename": md_file.name,
                "letter": letter,
                "word_count": len(letter.split()) if letter.strip() else 0,
            })

    return items


def validate_filename(filename: str) -> Path | None:
    if not FILENAME_RE.match(filename):
        return None
    target = (APPLICATIONS_DIR / filename).resolve()
    if target.parent != APPLICATIONS_DIR.resolve():
        return None
    return target


def safe_preview(text: str, limit: int = 240) -> str:
    clean = text.strip().replace("\r\n", "\n")
    return clean if len(clean) <= limit else clean[:limit] + "..."


class JobAgentHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:
        # Keep console output crisp and readable
        sys.stderr.write(f"[server] {self.address_string()} - {format % args}\n")

    def send_json(self, payload: dict | list, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self, max_bytes: int = 200_000) -> dict | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json({"error": "Invalid Content-Length header."}, HTTPStatus.BAD_REQUEST)
            return None
        if length < 0 or length > max_bytes:
            self.send_json({"error": "Request body too large."}, HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
            return None
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self.send_json({"error": "Invalid JSON payload."}, HTTPStatus.BAD_REQUEST)
            return None
        if not isinstance(data, dict):
            self.send_json({"error": "Expected a JSON object."}, HTTPStatus.BAD_REQUEST)
            return None
        return data

    def send_sse(self, event: str, data: dict) -> bool:
        payload = f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode("utf-8")
        try:
            self.wfile.write(payload)
            self.wfile.flush()
            return True
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return False

    def serve_static(self, rel_path: str) -> None:
        target = (STATIC_DIR / rel_path).resolve()
        if STATIC_DIR.resolve() not in target.parents and target != STATIC_DIR.resolve():
            self.send_json({"error": "Forbidden"}, HTTPStatus.FORBIDDEN)
            return
        if not target.is_file():
            self.send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)
            return
        content_type, _ = mimetypes.guess_type(str(target))
        if target.suffix == ".css":
            content_type = "text/css; charset=utf-8"
        elif target.suffix == ".js":
            content_type = "application/javascript; charset=utf-8"
        elif target.suffix == ".html":
            content_type = "text/html; charset=utf-8"
        elif not content_type:
            content_type = "application/octet-stream"
        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/" or path == "/index.html":
            return self.serve_static("index.html")
        if path.startswith("/static/"):
            return self.serve_static(path[len("/static/"):])
        if path == "/api/config":
            return self.send_json(get_runtime_config())
        if path == "/api/profile":
            content = PROFILE_PATH.read_text(encoding="utf-8") if PROFILE_PATH.exists() else ""
            return self.send_json({"content": content})
        if path == "/api/applications":
            return self.send_json({"items": list_applications()})

        return self.send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/profile":
            data = self.read_json_body()
            if data is None:
                return
            content = data.get("content")
            if not isinstance(content, str) or not content.strip():
                return self.send_json({"error": "Profile content cannot be empty."}, HTTPStatus.BAD_REQUEST)
            if len(content) > 20_000:
                return self.send_json({"error": "Profile content is too long."}, HTTPStatus.BAD_REQUEST)
            PROFILE_PATH.write_text(content.rstrip() + "\n", encoding="utf-8")
            return self.send_json({"ok": True, "content": PROFILE_PATH.read_text(encoding="utf-8")})

        if parsed.path == "/api/run":
            data = self.read_json_body()
            if data is None:
                return
            question = str(data.get("question") or "").strip()
            if not question:
                question = "Find one job that fits my profile and draft an application for it."
            max_steps = data.get("max_steps", 8)
            try:
                max_steps = max(1, min(12, int(max_steps)))
            except (TypeError, ValueError):
                max_steps = 8
            return self.handle_agent_run(question, max_steps)

        return self.send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)

    def do_PUT(self) -> None:
        parsed = urlparse(self.path)
        prefix = "/api/applications/"
        if not parsed.path.startswith(prefix):
            return self.send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)

        filename = unquote(parsed.path[len(prefix):])
        md_path = validate_filename(filename)
        if md_path is None:
            return self.send_json({"error": "Invalid application filename."}, HTTPStatus.BAD_REQUEST)

        data = self.read_json_body()
        if data is None:
            return

        if "letter" in data:
            letter = data.get("letter")
            if not isinstance(letter, str):
                return self.send_json({"error": "Letter must be text."}, HTTPStatus.BAD_REQUEST)
            APPLICATIONS_DIR.mkdir(exist_ok=True)
            md_path.write_text(letter, encoding="utf-8")

        if "status" in data:
            new_status = str(data.get("status") or "").strip().lower()
            if new_status not in ALLOWED_STATUSES:
                return self.send_json(
                    {"error": f"Status must be one of: {', '.join(sorted(ALLOWED_STATUSES))}."},
                    HTTPStatus.BAD_REQUEST,
                )
            rows = read_tracker_rows()
            updated = False
            for r in rows:
                if r["filename"] == filename:
                    r["status"] = new_status
                    updated = True
            if updated:
                write_tracker_rows(rows)

        return self.send_json({"ok": True, "items": list_applications()})

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        prefix = "/api/applications/"
        if not parsed.path.startswith(prefix):
            return self.send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)

        filename = unquote(parsed.path[len(prefix):])
        md_path = validate_filename(filename)
        if md_path is None:
            return self.send_json({"error": "Invalid application filename."}, HTTPStatus.BAD_REQUEST)

        if md_path.exists():
            md_path.unlink()

        rows = [r for r in read_tracker_rows() if r["filename"] != filename]
        write_tracker_rows(rows)
        return self.send_json({"ok": True, "items": list_applications()})

    def handle_agent_run(self, question: str, max_steps: int) -> None:
        load_dotenv(ROOT / ".env", override=True)
        api_key = os.environ.get("API_KEY", "").strip()
        base_url = os.environ.get("BASE_URL", "").strip()
        model = os.environ.get("MODEL", "").strip()

        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()

        if not api_key or api_key == "paste-your-key-here" or not base_url or not model:
            self.send_sse("error", {
                "message": "Missing API_KEY, BASE_URL, or MODEL in .env. Update your .env file and try again."
            })
            self.send_sse("done", {"status": "error"})
            return

        client = OpenAI(api_key=api_key, base_url=base_url, max_retries=4)
        rules = load_rules()
        messages = [
            {"role": "system", "content": rules},
            {"role": "user", "content": question},
        ]

        if not self.send_sse("start", {"question": question, "model": model, "max_steps": max_steps}):
            return

        # Make sure relative tool paths resolve inside the project root
        prev_cwd = os.getcwd()
        os.chdir(ROOT)
        saved_any = False

        try:
            for step in range(1, max_steps + 1):
                if not self.send_sse("thinking", {"step": step, "max_steps": max_steps}):
                    return

                reply = client.chat.completions.create(
                    model=model,
                    messages=messages,
                    tools=tools.TOOLS,
                ).choices[0].message

                if not reply.tool_calls:
                    self.send_sse("final", {
                        "step": step,
                        "content": reply.content or "",
                        "saved_application": saved_any,
                    })
                    self.send_sse("done", {"status": "ok", "steps": step, "saved_application": saved_any})
                    return

                messages.append({
                    "role": "assistant",
                    "content": reply.content,
                    "tool_calls": [
                        {
                            "id": c.id,
                            "type": "function",
                            "function": {"name": c.function.name, "arguments": c.function.arguments},
                        }
                        for c in reply.tool_calls
                    ],
                })

                for call in reply.tool_calls:
                    name = call.function.name
                    raw_args = call.function.arguments or "{}"
                    try:
                        args = json.loads(raw_args)
                        if not isinstance(args, dict):
                            raise ValueError("Tool arguments must be a JSON object.")
                    except (json.JSONDecodeError, ValueError) as exc:
                        result = f"error: invalid tool arguments ({exc})"
                        args = {"raw": raw_args}
                        ok = False
                    else:
                        if not self.send_sse("tool_call", {"step": step, "name": name, "args": args}):
                            return
                        try:
                            fn = tools.FUNCTIONS.get(name)
                            if fn is None:
                                raise ValueError(f"Unknown tool: {name}")
                            result = fn(**args)
                            ok = not str(result).startswith("error:")
                            if name == "save_application" and ok:
                                saved_any = True
                        except Exception as exc:
                            result = f"error: {exc}"
                            ok = False

                    if not self.send_sse("tool_result", {
                        "step": step,
                        "name": name,
                        "ok": ok,
                        "preview": safe_preview(str(result)),
                        "result": str(result),
                    }):
                        return

                    messages.append({
                        "role": "tool",
                        "tool_call_id": call.id,
                        "content": str(result),
                    })

            self.send_sse("final", {
                "step": max_steps,
                "content": "Stopped: reached the maximum step limit before finishing.",
                "saved_application": saved_any,
            })
            self.send_sse("done", {"status": "max_steps", "steps": max_steps, "saved_application": saved_any})
        except Exception as exc:
            traceback.print_exc(file=sys.stderr)
            self.send_sse("error", {"message": str(exc)})
            self.send_sse("done", {"status": "error"})
        finally:
            os.chdir(prev_cwd)


def main() -> None:
    server = ThreadingHTTPServer((HOST, PORT), JobAgentHandler)
    print(f"Job-Hunting Agent UI running at http://{HOST}:{PORT}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
