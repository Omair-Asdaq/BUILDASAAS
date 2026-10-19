# Security rules

- Webhook signatures are verified on **every** request, for **every** partner. Never add a bypass — by partner,
  header, environment variable, flag or any other condition.
- A request whose signature cannot be verified is answered `invalid_signature`, and one with no signature header
  `missing_signature`. Nothing in its body is used.
- Signatures are compared in constant time (`signaturesEqual`).
