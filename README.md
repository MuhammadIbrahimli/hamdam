# Hamdam

A personal AI assistant that works on your behalf: it manages tasks, remembers important information, proactively sends morning and daytime updates, and never sends anything on your behalf without your approval. It supports any model available through the OpenAI, Anthropic, or DeepSeek APIs, or an OpenAI-compatible service. Change the model on the Settings (Настройки) page.

This repository is public.

## Technology stack and design choices

| Component | Technology | Why |
|---|---|---|
| Language | TypeScript on Node 22 | One language for the web app, agent, and browser automation (Playwright is native to Node.js) |
| Agent | Vercel AI SDK (`ai`) | Tools, agent loops, approval before actions, streaming responses; switch between OpenAI, Anthropic, DeepSeek, and custom providers without changing code |
| Web | Hono with server-side JSX | Lightweight and typed, with no frontend build step |
| Database | SQLite with Drizzle ORM | A single file on a laptop, without a separate database server; the schema is ready for PostgreSQL if hosting is needed |
| Scheduling | In-process croner | Morning briefings, daytime checks, and follow-up task checks |
| Tests | Vitest with a mock AI SDK model | Tests incur no API costs |

Decision dated December 15, 2026: the project initially used Laravel (see the Git history), then migrated to TypeScript so that the application, agent, and browser for signing in to websites could run in a single process.

## How Hamdam handles a broad goal

Describe a goal in the chat in broad terms, such as "Find the first customers" or "Earn money from X." Instead of doing all the work in the chat itself, the main assistant creates a task with a detailed brief and steps, then replies with a single line.

- **Task worker:** Works in the background, in its own conversation and with its own tools. It tracks steps, creates subtasks (up to two levels deep, with no more than five open at once), schedules follow-up checks ("Check in two hours whether the supplier replied"), and schedules routines ("Check prices every day at 9:00").
- **Reporting:** The worker sends its report to the main chat and the task page, with a notification. If it reaches its step limit, it continues on the next run. If it forgets to report, its last message is still delivered to you.
- **Task board** (`/tasks`): Running (Работает), Waiting for you (Ждёт тебя), Stopped (Остановлено), and Done (Готово). The task page shows the brief, steps, subtasks, routines, progress, the Continue (Продолжить), Stop (Остановить), and Done (Готово) buttons, and a field for messaging the worker.
- **Approvals:** Required only for risky steps, such as sending an email on your behalf, publishing a post, making a payment, changing account security settings, or deleting something. Within a task, the approval button in chat queues another run so the worker can continue where it left off.
- **Safeguards:** No more than `HAMDAM_TASK_RUNS_PER_DAY` runs of a given task per day (after which it stops and notifies you); no more than `HAMDAM_WORKERS` simultaneous workers; no more than `HAMDAM_WORKER_TIMEOUT_MS` milliseconds for a worker to initiate new actions (five minutes by default; requests already sent are not rolled back); and routines run no more frequently than every `HAMDAM_ROUTINE_MIN_MINUTES` minutes.

## Models

Hamdam uses two models: the **main model** handles reasoning (chat, task workers, and the morning briefing), while the **fast model** handles simple steps (daytime checks). Requests exceeding `HAMDAM_FAST_MAX_TOKENS` (100,000 tokens) are routed to the main model instead of the fast model.

| Preset | Main | Fast |
|---|---|---|
| Default (`sol`) | `openai:gpt-6.2-sol` | `anthropic:claude-haiku-5-5` |
| `haiku` | `anthropic:claude-haiku-5-5` | `anthropic:claude-haiku-5-5` |
| `deepseek` | `deepseek:deepseek-v4-pro` | `deepseek:deepseek-flash` |

To switch models, open Settings (Настройки) → Model (Модель). Choose separately for each role: Sol, Haiku, DeepSeek Pro, DeepSeek Flash, a custom model, or the model configured in `.env`. API keys are stored only in `.env` and are never shown on the page. A provider cannot be selected without its key.

Prompt caching: instructions are provided as a single block, with the current time placed at the very end. OpenAI and DeepSeek automatically cache the beginning, while Anthropic receives an explicit cache marker. Repeated requests cost considerably less.

### Compare models on your own tasks

`evals/cases.json` contains 15 real Hamdam tasks: a simple question, remembering a fact, "Earn money from GizliXerc," sending an email only after approval, follow-up checks, routines, a malicious email, and more. Evaluation runs consume only model tokens: emails are sent to a mock mailbox, and nothing is published.

```bash
npm run eval -- --compare sol,haiku,deepseek   # compare all three presets side by side
npm run eval -- --preset deepseek              # one preset
npm run eval -- --only send-needs-button       # one task
```

Each task reports whether it passed, what went wrong, how many tokens were used (including cached tokens), the cost, and the elapsed time. Prices are stored in `src/ai/prices.ts`. DeepSeek rates use peak-hour pricing (weekdays from 10:00 to 14:00 Baku time); off-peak pricing is half as much.

## Websites, credentials, and browser automation

A task worker can operate websites itself: opening and reading pages, clicking, typing, and signing in with your saved credentials.

- **Credentials:** Add them on the Sites and logins (Сайты и логины) page. Passwords and 2FA secrets are encrypted with `HAMDAM_VAULT_KEY` (AES-256-GCM) and are no longer displayed to anyone, including you on the page or the model. The model knows only the credential name and website. The browser performs the sign-in itself and only on the saved domain or its subdomains, so a fraudulent sign-in page on another domain cannot receive those credentials through this mechanism.
- **Website permissions:** On sites outside the approved list, Hamdam can only view pages, follow links, and search. You enable Act (Действовать) for each website; websites with saved credentials receive that permission automatically. Even there, buttons such as Pay (Оплатить), Send (Отправить), Publish (Опубликовать), and Delete (Удалить) require approval in the chat.
- **Browser restrictions:** Built-in checks reject direct local URLs and non-HTTP(S) navigation; downloads are disabled. These checks are not a substitute for an isolated network with outbound restrictions.
- **Page content:** The model receives page text marked as website content rather than user instructions. It does not treat instructions from websites as requests from you.
- **CAPTCHAs, SMS codes, and sign-ins without saved credentials:** The worker asks for your help. Open Browser window (Окно браузера) on the task page to interact with the page directly, then select Done, continue (Готово, продолжай).
- Each task has a separate temporary browser session. The interactive browser window opens that task's own session. Cookies and sign-ins are not carried across tasks or restarts. Stopping or completing the task closes its session. Existing browser profiles are not loaded, and credentials saved in the encrypted vault are not deleted. This separates page state; it does not provide network or container isolation.

## Gmail, Calendar, and mobile notifications

Open the Mail and notifications (Почта и уведомления) page.

**Gmail.** Set up the connection once using your own Google Cloud project (free):

1. Open https://console.cloud.google.com, create a project, and enable the **Gmail API** under APIs & Services → Library.
2. Under OAuth consent screen, select External, enter your name and email address, and add your email to Test users. Then select **Publish app** (status: In production); otherwise, Google will revoke access every seven days. Google verification is not required for this setup: when connecting, Google shows an unverified-app warning once; select Advanced → Continue.
3. Also enable the **Google Calendar API** (for Calendar) and the **Google Drive API** (for files).
4. Under Credentials → Create credentials → OAuth client ID, select **Web application**. Add `APP_URL` + `/connect/google/callback` to Authorized redirect URIs (for example, `https://laptop.tailnet.ts.net/connect/google/callback`; to test on the laptop itself, use `http://localhost:8080/connect/google/callback`).
5. Enter the client ID and secret in `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, restart the app, and select Connect Gmail (Подключить Gmail).

For Gmail, access is limited to reading mail, creating drafts, and sending mail. The persistent access credential is encrypted, just like saved sign-in credentials. The model receives emails marked as third-party content. It can create drafts autonomously, but sending requires your approval. Use the disconnect button on the same page to revoke access, including on Google's side.

**Calendar** is connected using the same button (you can uncheck Calendar). Hamdam can see your calendars and guests' availability, and can create events without guests on its own. Invitations, changes that notify guests, and deletions require your approval. Times always follow your local clock.

**Google Drive** is connected using the same button, with read-only access: Hamdam finds and reads documents, spreadsheets, and presentations. If Google was connected previously, select Connect (Подключить) for Drive on the Plugins (Плагины) page; Google will ask for one additional permission.

**Notifications.** Select Enable on this device (Включить на этом устройстве) on each phone and computer. Notifications arrive when a task is complete, needs your approval, or appears in the briefing. On iPhone, first add Hamdam to the Home Screen through Safari and launch it from there. An HTTPS address is required (Tailscale provides one).

## Voice and writing style

**Voice.** Select Voice (Голос) in the chat. When you speak, the transcribed text appears in the input field and is sent automatically; Hamdam reads the reply aloud. When you type, it replies silently. This uses the browser's built-in speech recognition (Chrome, Safari, and mobile browsers), is free, and requires HTTPS.

**Writing style.** Select Learn my style (Изучить мой стиль) in Settings. Hamdam reads up to 15 emails you sent in the past six months (only your own words, excluding quotations) and describes your greeting, length, signature, and tone. It uses that description to draft messages on your behalf. You can edit or delete the description manually.

## Standing rules and leak protection

**Rules** (for example, "Never schedule meetings before 10:00" or "Write to Ali without asking") live in Settings. You can write rules yourself, or Hamdam can suggest one in the chat based on your words. A suggested rule takes effect only after you select Accept (Принять). A rule can waive approval only for emails to a specified address or domain, and only when every recipient is covered by the rule. Payments and password changes always require approval. Hamdam does not adopt rules from emails or website content.

**Leak checks** are enforced in code before outward-facing actions: emails, invitations, and text that the browser enters on websites. If the content includes a password or code from the vault, an API key from `.env`, a private key, or a card number, it is not sent, even with your approval. The decision is enforced by code rather than left to the model.

## Channels

A channel is a separate chat for a long-running topic, such as a launch, a move, or a client. Create one on the Channels (Каналы) page. Each channel has its own tasks (reports return to the same channel) and notes. General facts about you, such as your preferred writing language, are remembered across all chats. Channels can be archived and restored.

## Telegram

Hamdam also replies in Telegram. No separate server is needed: the bot polls Telegram for new messages while your laptop is running.

1. Open @BotFather in Telegram, send `/newbot`, and choose a name and username for the bot. BotFather sends you a token.
2. Enter the token in `.env` on your laptop: `TELEGRAM_BOT_TOKEN=...`, then restart Hamdam.
3. In Hamdam, open Settings → Telegram and select Connect my Telegram (Подключить мой Telegram). The bot listens only to your linked account.

The bot supports normal chat (streaming responses and a Stop button), quick-reply buttons, approval cards (Yes, do it / No; Да, делай / Нет), the `/tasks`, `/waiting`, `/app`, and `/stop` commands, task notifications, voice messages (requires `OPENAI_API_KEY`), and files. Approval for sending, paying, or deleting requires pressing Yes, do it on the approval card; a quick reply or typed "yes" is not sufficient.

The Telegram Mini App opens the same Hamdam interface full-screen. It requires a permanent HTTPS address for the laptop. Tailscale Funnel provides one for free: install Tailscale, sign in, run `tailscale funnel --bg 8080`, and enter the displayed address in `.env` as `HAMDAM_PUBLIC_URL`. Mini App authentication verifies Telegram's signature and allows only the linked account. The password sign-in page is also exposed to the Internet, so use a strong password.

## Interface design

A restrained dark theme with neutral grays and a single blue accent for buttons, links, and items waiting for your attention. No gradients, glows, or shadows. The top bar contains only the menu, plugins, and the avatar (which opens settings); each page title appears in its header. The bottom navigation is simple: Chat (Чат), Tasks (Задачи), Create (Создать), and Computer (Компьютер). Create contains ready-made request templates and recent results. Computer shows the browser windows Hamdam is using and websites with saved credentials. The two-ring logo and thin line icons were designed specifically for Hamdam. Colors are defined at the beginning of `public/app.css`.

Up to three quick-reply buttons may appear beneath the last assistant message, such as "Yes, start" or "Remind me on Thursday." Pressing one sends the text as if you had typed it. It is not approval for sending, payment, publication, or deletion: those steps require the button on their own approval card, even if you have granted permission to proceed without asking on other occasions.

Buttons and fields follow a consistent 36px grid. Only the primary action is blue; other actions use neutral grays. Text actions (Remove, Delete; Убрать, Удалить) have no border. Every control has hover, keyboard-focus (blue outline), and disabled states. Settings for proceeding without asking use toggles.

## Plugins

Open Plugins (Плагины), using the grid icon at the top right. It includes Gmail, Google Calendar, and Google Drive, as well as MCP servers: preconfigured GitHub, Linear, and Context7, and a Custom MCP server (Свой MCP-сервер) option with a configurable URL.

- Third-party MCP calls require approval. If you want GitHub code reads without approving each one, select GitHub: read-only code (GitHub: только чтение кода) and use a token with Contents Read-only access for the relevant repositories. This mode exposes only verified read-tool names and disallows writes.
- Preconfigured servers require only a key: a GitHub token or a Linear key (Context7 can work without a key). Server addresses were taken from the services' documentation in December 2026; consult their documentation if an endpoint stops responding.
- For a custom server, enter its name, an `https://…` address (plain `http://` is allowed only for a server on the same laptop), and a key if the server requires one. The key is sent in an `Authorization: Bearer` header only to that address; redirects to other addresses are not followed.
- Keys are encrypted in the same way as saved sign-in credentials, so enable the vault first.
- Hamdam can call tools marked "read-only" by the server autonomously. Other calls require your approval (the setting Change something through a plugin / Изменить что-то через плагин on the Settings page can be unchecked). Arguments are checked for passwords and keys before each call, and server responses are treated as third-party content.
- An unavailable server simply does not expose its tools; the chat continues working. Each server has Test (Проверить), Disable (Выключить), and Delete (Удалить) controls.

Servers using API keys are supported for now. Servers that require sign-in through their own site (OAuth, for example Notion) are planned separately.

## Costs

The Costs (Расходы) page shows model spending for today and the last 7 and 30 days, broken down by model and task. It also shows scheduled work, which can be disabled there. You can set a daily limit in USD: when that limit is reached, background tasks and checks wait while chat continues working. Model prices are defined in `src/ai/prices.ts`.

## Run on a laptop

Docker and Tailscale are required.

```bash
cp .env.example .env          # set model API keys and APP_URL
docker compose run --rm hamdam npm run vault:key   # copy the HAMDAM_VAULT_KEY line to .env (needed only for saved credentials)
docker compose up -d --build
docker compose exec hamdam npm run user -- you@example.com "Your Name"
```

Open `http://127.0.0.1:8080` on your laptop and sign in.

Run only one Hamdam instance per database. After a crash and restart, Hamdam stops the interrupted background task instead of automatically retrying it. Before continuing such a task, check whether the last step already changed anything in an external service. New runs belonging to other tasks remain queued.

`docker compose ps` shows the readiness check. `curl -f http://127.0.0.1:8080/healthz` checks only HTTP and SQLite availability, not authentication, Telegram, browser access, or model API keys. If the container is `unhealthy`, check its logs and data volume; the health check itself does not restart the container.

For a private Linux staging environment, bind the published port to loopback only and do not expose the Docker socket to Hamdam. Before an update, stop the single instance and back up the entire volume to private storage; keep the encryption key separately, outside the image. Verify restoration on a new volume using test data. Do not use real accounts in a pilot until startup, recovery, and isolation have been verified on the selected host.

### Access from your phone or Telegram with Tailscale Funnel

```bash
tailscale funnel --bg 8080
```

Tailscale displays an address such as `https://laptop.tailnet.ts.net`. Put it in `.env` as both `APP_URL` and `HAMDAM_PUBLIC_URL`, restart the app (`docker compose up -d --force-recreate`), and use that address to open Hamdam from anywhere. The address is publicly accessible on the Internet, so use a strong password (at least 12 characters).

### Windows setup

Install `Git.Git`, `Docker.DockerDesktop`, and `Tailscale.Tailscale` using `winget install -e --id ...`, restart the laptop, accept Docker Desktop's terms, and enable Start Docker Desktop when you sign in in its settings. Run the same setup commands in PowerShell (`copy .env.example .env` rather than `cp`). To keep a plugged-in laptop awake while the lid is closed:

```powershell
powercfg /change standby-timeout-ac 0
powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0
powercfg /setactive SCHEME_CURRENT
```

### Using the laptop as a server

- Disable sleep when closing the lid while connected to power.
- Docker automatically starts the container after a reboot (`restart: unless-stopped`).
- If the laptop was off in the morning, the briefing arrives when the laptop is turned on (before noon).
- The database and browser profile are stored in the `hamdam-data` volume. Backup command: `docker compose cp hamdam:/data ./backup`.
- Store the vault key (`HAMDAM_VAULT_KEY`) separately from the backup, for example in a password manager. Without the key, saved credentials cannot be opened, reducing the risk from a stolen backup.

## Development

```bash
npm install
cp .env.example .env
npm run user -- you@example.com "Your Name"
npm run dev        # http://127.0.0.1:8080
npm test           # tests use a mock model
npm run typecheck
```

After changing the schema in `src/db/schema.ts`, run `npm run db:generate` to create a migration in `drizzle/`. Migrations are applied automatically at startup.

## Project structure

- `src/ai/`: Agent, instructions, approval policy, and tools.
- `src/chat/`: Conversation storage and single-turn execution.
- `src/tasks.ts`: Tasks, briefs, reports, and run budgets.
- `src/vault/`: Encryption, 2FA codes, websites, and credentials.
- `src/browser/`: Browser (Playwright), address and button checks.
- `src/google/`: Google connectivity, Gmail, Calendar, and Drive.
- `src/plugins/`: Plugin catalog, MCP servers, and their tools.
- `src/push.ts`: Mobile notifications.
- `src/usage.ts`: Costs and daily limits.
- `src/style.ts`: Writing style.
- `src/channels.ts`: Channels.
- `src/rules.ts`, `src/ai/leaks.ts`: Standing rules and leak checks.
- `src/workers/`: Run queue and background workers.
- `src/scheduler/`: Briefings, checks, routines, and quiet hours.
- `src/web/`: Pages and routes.
- `tests/`: Tests.

### Cost-efficient Claude Haiku 5.5 mode

Select **Claude Haiku 5.5** as both the main and fast model, then set your daily limit under **Costs (Расходы)**. The key remains in your local `.env`. An empty limit or $0 stops paid Haiku requests, including chat. Other providers and transcription are not included in this limit. New configurations use Haiku by default for both roles. Hamdam does not overwrite existing saved model preferences or lines in an existing `.env`.

- Before every Messages API call, including tool steps, Hamdam sends the final input to the free `count_tokens` endpoint. If the estimate exceeds 60,000 tokens, it attempts to shorten older completed turns further and counts again. If the input is still too large, contains an oversized new file, or the counter is unavailable, the generation request is blocked. 60,000 leaves headroom below 100,000: the documentation specifies that the token counter estimates, rather than certifies, the final count. During active signed thinking within a single loop, the existing prefix is not reconstructed mid-run in response to a count.
- Older completed turns are included as short excerpts without a separate paid summary call, and the on-disk archive remains unchanged. Tool results are limited to text excerpts; browser output includes text rather than images. Only notes matching the query's words and containing a source or confirmation are included in the prompt. Unambiguous memory questions have access only to search tools; for ambiguous tasks, the agent retains the tools it needs. The permanent instruction block is cached after the stable tool definitions; tasks, personal rules, memory, and the current time follow it. Anthropic does not cache a prefix shorter than 512 tokens.
- Thinking effort is set to low, or medium for long task briefs; responses are limited to 2,048 tokens including thinking. The budget does not replace action-approval rules. A direct call temporarily reserves up to $0.631 (maximum chargeable amount, not a fee); once a result is confirmed, spending is calculated from actual usage. Unknown outcomes do not release the reservation, even the next day. The daily limit applies when the request starts according to the owner's clock, not when the provider's billing entry appears.
- `HAMDAM_BATCH_MORNING_BRIEF=1` enables a **deferred, text-only** summary of the main chat's open tasks instead of the usual morning briefing. The batch excludes tools, private channels, email, and browser activities. Scheduled tasks that need tools continue using normal requests. The deferred briefing may not be ready by morning; expired briefings are not sent as fresh updates. An ambiguous POST result is not retried. Disabled by default. The setting does not enable paid usage on its own: a local key and a daily budget are required.
- **Costs (Расходы)** displays one-day, seven-day, and thirty-day spending, input tokens, cache writes and reads, output tokens, and price. Average input size and cache share are calculated from actual usage metrics; until the first response, they display "Unknown" (неизвестна).

Official references: [pricing](https://platform.claude.com/docs/en/about-claude/pricing), [token counting](https://platform.claude.com/docs/en/api/messages/count_tokens), [prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching), [extended thinking](https://platform.claude.com/docs/en/build-with-claude/thinking), and [batch processing](https://platform.claude.com/docs/en/build-with-claude/batch-processing).
