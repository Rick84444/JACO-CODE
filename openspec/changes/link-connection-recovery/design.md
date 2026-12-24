# Design
The pairing ends on 401, on close code 4003, or on a 403 whose JSON body carries one of the relay's own device codes. Every other refusal keeps the credential and plans one attempt: 10 s for 408 and 5xx, 60 s otherwise. The body is read with a 4 KB and 3 s bound, and an answer that arrives after a stop, a new pairing or a new attempt is ignored.

A protocol ping goes out every 20 s. Cloudflare answers it without waking the Durable Object, so the relay is unchanged. Two unanswered pings end the connection through the existing close path; one alone can be a computer catching up after standing still. Calls are never replayed.

Falsifiers: a healthy quiet or stalled process loses its connection, or a revoked device keeps retrying. Both are tested.
