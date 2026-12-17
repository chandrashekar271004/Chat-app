# Vedaz Chat: open-source assignment

A small WhatsApp-style chat app that updates in real time. It is built with React, Node, Socket.IO and MongoDB.
It is the chat part of [Vedaz](https://vedaz.io), made to work on its own: just people chatting.

**Your task:** the app works, but a few common chat features are missing on purpose.
Pick one from [docs/ASSIGNMENTS.md](docs/ASSIGNMENTS.md) and build it fully: server, live events, screen and tests.

## What already works

- Sign up / log in (JWT), find people, one-to-one chats
- Real-time messages over Socket.IO, with **optimistic send**, **retry** of failed messages, and no duplicates
- **Ticks**: sending, sent, delivered, read (blue)
- Chat list with last message, time, **unread badges**, search, newest chat first
- **Typing…** indicator, **online** status
- Attachments (photo, video, document: pick, or paste an image) and **voice notes** (record, pause, preview, play with speed control)
- End-to-end encrypted message text, with a separate passphrase-protected account key
- Clickable links, day separators, grouped bubbles, mobile layout (list or chat, with a back button)
- Server: ownership checks on every chat and message, rate-limited login, safe uploads, integration tests

## Run it

You need **Node 20 or newer**. Then:

```bash
npm install
npm run dev:memory     # no database to install: an in-memory MongoDB, already seeded with demo people
```

Open <http://localhost:5173>. Log in as `asha@example.com` in one window and `ben@example.com` in a private window
(the password for every demo account is `password123`), and chat between them. The demo seeder creates empty chats rather than plaintext sample messages. Each account must set up its own encryption passphrase before sending messages. You can also sign up with a new account.

Data from `dev:memory` disappears when you stop it. To keep it, use a real MongoDB
(`docker compose up -d mongo`, which binds it to `127.0.0.1:27018`, or your own), copy `server/.env.example` to `server/.env`,
set `MONGO_URI=mongodb://127.0.0.1:27018/vedaz-chat`, and run:

```bash
npm run seed           # optional demo data
npm run dev            # server on :5050, web app on :5173
```

| Command | What it does |
| --- | --- |
| `npm run dev:memory` | server + web app on an in-memory, seeded database |
| `npm run dev` | server + web app on the MongoDB from `server/.env` |
| `npm test` | server integration tests (they start their own in-memory MongoDB) |
| `npm run typecheck` | TypeScript check of the web app |
| `npm run build` | production build of the web app |

## Run two server instances

Docker Compose can start MongoDB, Redis, two chat servers, and an Nginx proxy:

```bash
docker compose --profile cluster up --build -d
```

The API and Socket.IO proxy is at <http://localhost:8080>. Point the Vite client at it by setting
`VITE_API_URL=http://localhost:8080` in `client/.env.local`, then start only the client with `npm run dev -w client`.
The demo accounts are seeded on first startup. Set `JWT_SECRET` in the environment before using the stack beyond local
development. To stop the containers while keeping the database, run `docker compose --profile cluster down`.

The cross-instance integration test forces its two sockets onto different servers through the proxy:

```bash
docker compose --profile cluster --profile test run --rm integration-test
```

## Deploy on Render

For a free Render deployment backed by MongoDB Atlas, follow [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). It covers Atlas setup, Render environment secrets, free-tier limitations, and uploads.

## How it is organised

```
server/src
  models/        User, Chat (direct or group), Message
  controllers/   auth, users, chats, messages (REST)
  services/      messageService: saves a message and delivers it; moves ticks forward
  socket/        Socket.IO: login by token, one room per user, the events below
  middleware/    auth, uploads (safe types only), errors
client/src
  context/       AuthContext, SocketContext (+ useSocketEvent)
  hooks/         useChatInbox (the list), useConversation (one open chat)
  components/    ChatList, ConversationView, MessageBubble, Composer, ...
  utils/         message merging, link detection, date formatting
```

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before you start. It explains how data flows, the socket events,
and the rules the code depends on (for example, a message status never goes backwards).
The encryption design, key-loss behavior, and its threat-model limitations are also documented there.

## Hiring assignment

This repo is also used to hire. Here is the short version. The full rules are in [docs/HIRING.md](docs/HIRING.md).

1. Pick one assignment (level A or B) from [docs/ASSIGNMENTS.md](docs/ASSIGNMENTS.md).
2. Open an issue with the "Take an assignment" template.
3. **Wait.** Do not start until a maintainer comments "Assigned". Your 24 hours begin at that comment.
4. Fork this repo and make a branch named `feature/<ID>-<short-name>`, for example `feature/B2-message-reactions`.
5. Build it, then make sure `npm test`, `npm run typecheck` and `npm run build` all pass.
6. Open a pull request titled `[<ID>] <Title>`, for example `[B2] Message reactions`.
7. Send that PR title and link in our **Internshala chat**, so we can match it to you.

Two rules:
- **Never push to `main`.** Only work on your own branch and open a pull request. Maintainers do the merging.
- **Never work on an assignment you were not given.** Pull requests for unassigned work are closed.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) for branches, commits and the pull request checklist.

## Credits and licence

The chat screens, components and look (purple theme, Gilroy font, bubbles with tails, composer, voice player) are taken from the Vedaz app;
only the astrology, wallet, billing and navigation parts were left out. MIT licence, see [LICENSE](LICENSE).
