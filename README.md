# Job-Hunting Agent

An AI agent that **finds a job opening, drafts an application and tracks it**.
It is a model, three tools and a loop. The idea came from a student in our course.

It never sends anything. You read the draft, fix it, and decide.

## Files

| File | What it is |
|---|---|
| `agent.py` | The loop. **Read this first.** |
| `tools.py` | The three tools: read your profile, search jobs, save a draft. |
| `profile.md` | Your skills and the job you want. **Edit this one.** |
| `server.py` | Optional local web server (zero extra dependencies) for the Web UI. |
| `static/` | HTML, CSS, and JS frontend for the Web UI. |
| `.env.example` | Template for your secret key. |

## Run it

1. Click **Use this template → Create a new repository** (top right) to get your own copy. Make it Public.
2. Get a free API key at [openrouter.ai/keys](https://openrouter.ai/keys). Groq works too, see `.env.example`.
3. In a terminal (VS Code: **Terminal → New Terminal**):
   ```bash
   git clone https://github.com/YOUR-USERNAME/job-agent.git
   cd job-agent
   cp .env.example .env     # Windows PowerShell: copy .env.example .env
   # open .env and paste your key
   uv sync                  # creates the environment and installs everything from uv.lock
   uv run agent.py          # runs the agent
   ```
   Need `uv`? Install it from [docs.astral.sh/uv](https://docs.astral.sh/uv/getting-started/installation/).
   Need `git`? [git-scm.com/downloads](https://git-scm.com/downloads).

Never put your key in `agent.py` and never commit `.env`. The `.gitignore` already protects you.

## Web UI

Want a visual dashboard instead of the terminal? Start the local web app (no extra packages needed):

```bash
uv run server.py
```

Then open **http://127.0.0.1:8000** in your browser.

- **Agent Studio:** Run the agent with live streaming tool-call steps (`read_profile` → `search_jobs` → `save_application`) and a pipeline indicator.
- **Applications:** Filter saved drafts, inspect/edit cover letters with a `<150 words` counter, update statuses, copy text, and jump to the job link.
- **Profile:** Edit `profile.md` side-by-side with a live Markdown preview (with a public-repo privacy reminder).
- **Theme toggle:** Switch between Dark and Light mode from the sidebar.

The server binds locally to `127.0.0.1` and never exposes your `API_KEY` to the browser.

## Save your change to GitHub

```bash
git status                       # what did I change?
git add .
git commit -m "Use my own profile"
git push
```
No terminal available? Open the file on GitHub, click the pencil icon, edit and commit in the browser.

## Stuck on a command?

Ask your AI assistant. Tell it your operating system and paste the exact error:
*"I'm on Windows. Give me the commands to ___ and explain each one."*

## Understand it (no coding needed)

Paste `agent.py` into any AI assistant and ask:
1. "Explain this line by line for a beginner."
2. "What happens if a tool raises an error?"
3. "Why is there a `max_steps` limit?"

## Your Week 1 assignment

Make your own copy, clone it, run it with `uv`, then **change one thing**: put your own skills in `profile.md`, or change the rules in `agent.py`.
Commit and push it, then submit your repo link in the classroom.

## Good to know

- Jobs come from [Himalayas](https://himalayas.app), filtered to remote jobs open to Pakistan. Living elsewhere? Change `"PK"` in `tools.py`. Always read the full job post before applying.
- Drafts are saved in `applications/`, which stays on your computer and is not uploaded to GitHub.
- This repo is public. Keep your phone number, email and address out of `profile.md`.
- Free keys have daily limits. OpenRouter allows about 50 free requests a day, and one run uses around 5.
