# Architecture

## The big picture

```
 Browser A ──REST/socket──┐      ┌── Express + Socket.IO instance 1 ──┐
                           ├─────┤                                    ├── MongoDB
 Browser B ──REST/socket──┘ proxy└── Express + Socket.IO instance 2 ──┘
                                      │                 │
                                      └────── Redis ────┘
```

- **REST** (`/api`) loads things: chat list, a page of messages, find people, upload files, log in.
- **Socket.IO** carries everything live: new messages, ticks, typing, who is online.
- A person has one socket **room**, `user:<id>`. Every open app of that person (phone and laptop) joins it, so an event sent
  to the room reaches all of them. `server/src/socket/realtime.js` is the only place that knows about rooms.
- Set `REDIS_URL` to enable the Socket.IO Redis adapter. It shares room broadcasts and socket queries across instances;
  without it, one server process uses Socket.IO's in-memory adapter.
- Presence uses `fetchSockets()` on the shared user room, so an account is online while any app is connected to any instance.
  The last disconnect broadcasts offline; disconnecting one of several apps does not.

## Data model

| Model | Fields |
| --- | --- |
| User | name, email, passwordHash, avatarUrl, about, lastSeenAt, optional E2EE public key and passphrase-encrypted private key |
| Chat | type (`direct` / `group`), participants[], optional name, admins[], pairKey (unique direct-pair key or group key), lastActivityAt |
| ChatPreference | chat, user, pinned, muted, archived (unique per user and chat) |
| Message | chat, sender, empty `content` for new encrypted text, encrypted payload (AES-GCM ciphertext and one ECDH/HKDF-wrapped message key per member), attachments[], optional `replyTo`, reactions[] (one per user), `starredBy[]`, `forwarded`, `deletedFor[]`, optional `deletedAt` and `editedAt`, type (`text` / `system`), `deliveredTo[]`, `readBy[]`, status (`sent` / `delivered` / `read`) |

## Sending a message

```
sender app                              server                                  receiver app
 1. makes id, shows message "sending"
 2. emit newMessage {chatId,message,_id,replyTo?} ─►
                                          checks sender is in the chat
                                          saves Message (same _id), bumps chat.lastActivityAt
                      ◄─ messageSent ─────  to the sender's apps  (→ "sent")
                                          ───────── newMessageReceived ─────────►  shows it
                                                                                  3. emit message_delivered
                      ◄─ messages_status {delivered} ◄──────────────────────────
                                                                                  4. chat on screen → messages_read
                      ◄─ messages_status {read} ◄───────────────────────────────
```

- **Message ids come from the sender's app** (a MongoDB-style hex id). The message has its final id before the server sees it, so
  `messageSent` replaces the optimistic copy and a **retry can never create a duplicate**: the server stores an id once.
- No answer within 10 s → the message becomes `failed` and shows a retry button.
- **Status only moves forward** (`sent < delivered < read`). On the server `advanceStatus` filters on this; on the client `mergeMessages` does. Group messages track `deliveredTo` and `readBy` per recipient; the global tick becomes `read` only after every other member has read it.
- If the receiver was offline, their messages become `delivered` when they connect.
- Group messages and message changes are delivered to every other current member. Typing and presence likewise cover every other member in shared chats.

## Socket events

Client → server

| Event | Payload | Notes |
| --- | --- | --- |
| `newMessage` | `{ chatId, encryptedPayload, _id, replyTo? }` + ack `{ ok, error?, code?, retryAfterMs? }` | encrypted text only; attachments go through REST |
| `message_delivered` | `{ chatId, messageIds }` | |
| `messages_read` | `{ chatId, messageIds }` | |
| `typing` / `stopTyping` | `{ chatId }` | |

Server → client

| Event | Payload | To |
| --- | --- | --- |
| `messageSent` | message DTO | the sender's apps |
| `newMessageReceived` | message DTO | every other current chat member's apps |
| `messages_status` | `{ chatId, messageIds, status }` | the sender's apps |
| `userProfileUpdated` | `{ userId, name, about, avatarUrl }` | the user's chat partners |
| `messageReactionsUpdated` | `{ chatId, messageId, reactions: [{ user, emoji }] }` | both chat participants' apps |
| `messageDeleted` | `{ chatId, messageId, mode, userId? }` | delete-for-me: the user's apps; delete-for-everyone: both participants' apps |
| `messageEdited` | message DTO with updated `content` and `editedAt` | both chat participants' apps |
| `chatSettingsUpdated` | `{ chatId, pinned, muted, archived }` | all of that user's apps |
| `groupUpdated` / `groupRemoved` | `{ chatId }` | current members / a removed member's apps |
| `messageStarred` | `{ chatId, messageId, starred }` | all of that user's apps |
| `typing` / `stopTyping` | `{ chatId, senderId }` | the other person |
| `isOnline` | `{ userId, online, lastSeenAt? }` | people who share a chat with that user; `lastSeenAt` is sent when going offline |
| `onlineUsers` | `[userId]` | the socket that just connected |

### Socket abuse protection

`newMessage` and `typing` / `stopTyping` are rate-limited per user across their connected sockets. Messages allow a burst of 30 and refill at 1 token per second; typing allows a burst of 6 and refills at 0.5 tokens per second. With `REDIS_URL`, token buckets and spam cooldowns are atomic and shared across server instances; without Redis, each server process enforces them in memory.

Five rate-limit rejections within five seconds trigger a ten-second per-user cooldown. Throttled events receive `{ ok: false, code, error, retryAfterMs }`, where `code` is `RATE_LIMITED` or `SPAM_GUARD`. If Redis is unavailable, the fail-closed acknowledgement uses `RATE_LIMITER_UNAVAILABLE` and a clear service-unavailable message. Message clients keep throttled outbox items queued and retry after the supplied delay.

## Running multiple instances

`docker-compose.yml` runs MongoDB, Redis, two server instances, and an Nginx proxy. The proxy uses client-IP affinity for
normal Engine.IO polling requests and WebSockets; the `instance=1` / `instance=2` query override is reserved for the
integration test so it can deterministically connect each test user to a different instance. Run the test with
`docker compose --profile cluster --profile test run --rm integration-test`.

## REST API

| Method and path | Purpose |
| --- | --- |
| `POST /auth/register`, `POST /auth/login`, `GET /auth/me` | accounts |
| `GET /users?search=` | people to chat with |
| `PATCH /users/me` | update my name/about and optionally upload an avatar |
| `GET /users/me/encryption`, `PUT /users/me/encryption` | load or create the caller's public key and passphrase-encrypted private-key bundle |
| `POST /users/me/encryption/reset` | replace the caller's encryption key; previously encrypted messages cannot be recovered with the new key |
| `GET /chats` | my chats with `lastMessage` and `unreadCount` |
| `POST /chats {userId}` | open (or create) the chat with someone |
| `POST /chats/group` | `{ name, memberIds }` creates a named group with the caller as its first admin |
| `PATCH /chats/:chatId/group` | admin actions: rename, add/remove members, promote/demote admins; any member may leave |
| `GET /chats/:chatId` | one chat |
| `GET /chats/:chatId/encryption-keys` | current members' public keys (chat members only) |
| `PATCH /chats/:chatId/settings` | update this user's `pinned`, `muted`, or `archived` chat preferences |
| `GET /messages/:chatId?limit&before` | a page of messages, oldest first. `before` = id of the oldest you have. Returns `hasMore` |
| `GET /messages/:chatId/search?q=<term>&limit=20&before=<messageId>` | authenticated chat-member search of message text. `q` is required (1–200 characters); `limit` defaults to 20 (max 100). Returns `{ messages, hasMore }`; results are newest first by `createdAt`/`_id` descending. Optional `before` is the last result id and returns older matches. Messages hidden for you or deleted for everyone are excluded. |
| `PUT /messages/read/:chatId` | mark messages from other members as read for the current member |
| `PUT /messages/:messageId/reactions` | `{ emoji }` to set/change a reaction, `{ emoji: null }` to remove it; supported emoji: 👍 ❤️ 😂 😮 😢 🙏 |
| `DELETE /messages/:messageId` | `{ mode: "me" }` hides it only for you; `{ mode: "everyone" }` is sender-only within 15 minutes, replaces content with a deletion notice, and removes attachments from disk |
| `PATCH /messages/:messageId` | `{ content }` edits the sender's non-deleted message within 15 minutes; the receiver sees an edited marker |
| `POST /messages/attachments` | multipart: `chatId`, `id?`, `content?`, `replyTo?`, `files[]` |
| `PUT /messages/:messageId/star` | `{ starred }` toggles this user's star on a visible message |
| `GET /messages/starred?limit&before` | this user's visible starred messages, newest first |
| `POST /messages/:messageId/forward` | `{ chatIds }` forwards to 1–10 chats the sender belongs to, copying attachment files |

All routes except register/login need `Authorization: Bearer <token>`. Sockets send the token in `auth.token`.

Message text search uses a MongoDB text index on `Message.content`; it only finds legacy plaintext messages. New encrypted messages cannot be indexed by the server.

## End-to-end encryption (D3)

The browser generates a P-256 ECDH account key pair. It exports the private key only long enough to encrypt it with AES-GCM; the wrapping key is derived from a separate user passphrase using PBKDF2-SHA-256 (310,000 iterations and a random 16-byte salt). Only the public key and encrypted private-key bundle are sent to the server. The private key is imported as non-extractable after unlock and held in memory for the signed-in browser session.

For each text message, the browser generates a random 256-bit AES-GCM content key and a random nonce. The message id and chat id are authenticated as additional data. The content key is separately wrapped for every current chat member (including the sender) using P-256 ECDH and HKDF-SHA-256, with a unique per-message derivation context. Edits and forwarded copies are encrypted as new payloads. Captions are encrypted; attachment bytes themselves are not.

The server validates that the sender's key matches their registered public key and that each current chat member has exactly one envelope. It rejects new plaintext text when `REQUIRE_E2EE` is enabled (the default). `REQUIRE_E2EE=false` is intended only for the existing legacy server tests and controlled development; do not disable it in a deployed environment.

### Threat model and limitations

- Protects new message text (including edited text, forwarded text, and attachment captions) from database readers and the chat API. The server stores empty message `content` for these messages and the browser decrypts them.
- Existing messages written before E2EE are not automatically re-encrypted; their original plaintext remains in the database and is displayed as legacy content. Re-encrypting them requires the original sender's private key, which the server does not have.
- Losing the separate encryption passphrase makes the account private key unrecoverable. Resetting creates a new key and does not restore messages encrypted to the old key. Other participants with their old keys can still read their copies.
- Search cannot search new E2EE text because doing so would require exposing the text or a separate privacy-preserving search design. Search currently only returns legacy plaintext matches.
- Attachment files and their names, group names, membership, participant identities, timestamps, delivery/read state, reactions, and structured group system-event IDs are not hidden by this text-encryption design. The server also sees message sizes and routing metadata.
- A group member added later receives no envelope for earlier group messages. Removing a member prevents them from receiving future envelopes, but cannot revoke text or keys they already obtained.
- This design does not independently authenticate public keys with fingerprints, signatures, or a transparency log. The server can substitute keys or serve modified client code; a malicious server can therefore attempt a man-in-the-middle attack. Users must trust the app delivery and account server for key distribution.
- A compromised browser/device or malicious extension can read plaintext while messages are unlocked. This is not a defense against endpoint compromise, account takeover, backups of the database plus weak passphrases, or a user copying message text.

## Client

- `useChatInbox(openChatId)` owns the chat list (React Query cache key `['chats']`) and updates it from socket events, so the list
  and the badges stay right without refetching. It also sends `message_delivered` / `messages_read`.
- `useConversation(chatId)` owns the messages of the open chat: loading, sending, retry, ticks, typing, reactions, and deletion.
- Voice-note players decode a compact waveform, retain playback position per audio URL, and support touch hold-to-record with slide-left cancellation.
- Text messages are saved to a per-user localStorage outbox and flushed in order when the authenticated socket connects; retries reuse the original message id.
- Browser notifications can be enabled from the chat list; hidden tabs notify for other chats, and unread totals prefix the document title.
- Chat preferences are stored per user and sync to that user's other devices; pinned chats sort first, muted chats do not notify or count in the title, and archived chats have their own list filter.
- Messages can be starred per user and browsed in the starred list; forwarding validates membership in the source and every target chat and creates independent attachment copies.
- Group chats support member/admin management, system notices, group-wide message/typing/presence delivery, and per-member read receipts.
- Photo attachments open a preview dialog before upload, where people can add or remove up to five images and include a caption.
- The page (`ChatsPage`) shows the list and the open chat side by side on desktop and one at a time on a phone.

## Where to hook in

- New message kinds: `Message.type` enum, `messageDto.js`, `MessageBubble.tsx`.
- Anything that changes a message after sending (edit, delete, react): a new socket event to the other person, plus REST/socket handler that checks the sender and the chat.
- The inbox preview: `listChats` in `chat.controller.js` and `applyMessage` in `useChatInbox.ts`.
