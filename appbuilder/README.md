# App Builder — Salesforce Entity Bridge

Runtime actions for the plugin and the `sf-form` block. Replace `{namespace}` with your App Builder Runtime namespace (shown by `aio app info` or in the Console workspace).

| | |
| --- | --- |
| Package base | `https://{namespace}.adobeioruntime.net/api/v1/web/salesforce-entity-bridge` |
| OAuth callback | `https://{namespace}.adobeio-static.net/api/v1/web/salesforce-entity-bridge/oauth-callback` |

## Actions

| Action | Auth | Purpose |
| ------ | ---- | ------- |
| `entities` | IMS token + `x-gw-ims-org-id` in `ALLOWED_IMS_ORG_IDS` | List createable sObjects, limited to the plugin Settings list and to `ALLOWED_ENTITIES` when set |
| `describe` | IMS token + `x-gw-ims-org-id` in `ALLOWED_IMS_ORG_IDS` | Creatable fields of one allowed sObject |
| `submit` | Public: published-form allowlist, optional entity allowlist, Origin check, Turnstile (required), honeypot, rate limit | Create a record |
| `oauth-callback` | Public: OAuth `state` | One-time setup; remove after the token is stored |

All actions use `nodejs:22` and `LOG_LEVEL: info`. See the Security section of the [root README](../README.md#security) for how `/submit` validates submissions.

## Setup

```sh
aio console workspace download   # gitignored; then:
aio app use <downloaded-workspace>.json
cp .env.example .env              # fill in SALESFORCE_*, ALLOWED_*, SUBMIT_*
npm i
npm test
aio app deploy
```

## Get a refresh token with the narrow scope

1. In the Salesforce Connected App, set **Selected OAuth Scopes** to only `api` and `refresh_token, offline_access`, and set the callback URL above.
2. Set `SALESFORCE_OAUTH_STATE` in `.env` to a random value and deploy.
3. Open in a browser (URL-encode the callback):

   ```
   {SALESFORCE_AUTHORIZATION_URL}?response_type=code&client_id={SALESFORCE_CONSUMER_KEY}&redirect_uri={SALESFORCE_CALLBACK_URL}&scope=api%20refresh_token&state={SALESFORCE_OAUTH_STATE}
   ```

4. Check that the callback shows `"scope": "api refresh_token"`, copy `refreshToken` into `SALESFORCE_REFRESH_TOKEN`, and redeploy.
5. Revoke the old token in Salesforce (**Connected Apps OAuth Usage** or the user’s **OAuth Connected Apps**).

Do not commit `.env`, `.aio`, or Console download JSON.
