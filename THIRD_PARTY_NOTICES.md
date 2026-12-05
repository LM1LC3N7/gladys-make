# Third-party notices

This integration is licensed under the Apache License 2.0 (see `LICENSE`). Its code is its own:
no third-party code is copied or ported. Parts of it (the `/data` store, the bounded HTTP request,
the test clocks, the cover drawing) come from other integrations of the same author
(gladys-zapier), under the same licence.

## Make API

At run time the integration calls the Make API v2 of the zone of the user's account
(`https://<zone>.make.com/api/v2`) with the token the user creates. The endpoints, the
`Authorization: Token …` header, the zones, the run statuses and the 429 code `IM310` come from the
public documentation (`developers.make.com/api-documentation`, OpenAPI documents of "Scenarios"
and "Scenarios / Logs", read on 2026-12-04); nothing of it is shipped in this repository nor in
the Docker image. No Make library or SDK is used. Using Make is subject to the terms of the user's
account. "Make" is a name of its owner, used here only to say which service is called.

Make and its logo are trademarks of Celonis s.r.o.. This integration is unofficial and is not affiliated with, endorsed or sponsored by Celonis s.r.o..
