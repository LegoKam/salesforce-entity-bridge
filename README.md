# Salesforce Entity Bridge — Experience Workspace plugin

An Edge Delivery Services / Experience Workspace plugin that connects to Salesforce, lists createable entities (Lead, Contact, …), lets authors pick fields and HTML control types, then inserts an Edge Delivery **`sf-form`** block. The block stores a JSON definition; on the published page it renders a presentable form. Submissions go to Salesforce through **Adobe App Builder** (I/O Runtime).

Salesforce credentials live only in the App Builder `.env` (deployed as action inputs). They are never stored in the da.live config, page content, or git.

Replace `{owner}`, `{repo}`, and `{namespace}` below with your GitHub owner, repository, and App Builder Runtime namespace.

| | |
| --- | --- |
| Preview | `https://main--{repo}--{owner}.aem.page/` |
| Live | `https://main--{repo}--{owner}.aem.live/` |
| Canvas | `https://da.live/canvas#/{owner}/{repo}/form` |

Plugin: [`tools/salesforce-entity-bridge/`](tools/salesforce-entity-bridge/) · Block: [`blocks/sf-form/`](blocks/sf-form/) · Runtime: [`appbuilder/`](appbuilder/)

---

## Walkthrough

### 1. Open the plugin

In Experience Workspace, open **Panels → Extensions → Salesforce Entity Bridge**.

![Plugin panel — Load entities and Build form](docs/screenshots/01-plugin-panel.png)

### 2. Configure settings

Open **Settings** and enter the App Builder base URL and the IMS org ID of the App Builder project. These are stored in the org’s da.live config (`secrets` sheet) and are not secret. Use **Test connection** to verify Runtime can list createable sObjects with your Adobe sign-in.

![Settings with successful Salesforce connection](docs/screenshots/02-settings-connected.png)

### 3. Choose an entity and fields

**Load entities**, filter (e.g. `lead`), select **Lead**, tick fields, and set a form title. Drag the **☰** handle to order fields (or focus it and press the up/down arrow keys); **Show selected** filters to checked fields so reordering is easier. Then **Build form**.

Selecting an existing `sf-form` block on the page loads it back into the picker: its entity, title, and fields, ticked and in the same order as the form.

![Lead selected — Fields step with Show selected and ↑↓ order](docs/screenshots/03-build-form-ready.png)

Selected fields show extra settings under the row, depending on the HTML type:

- **checkbox, select, select-multiple** — an **Options** editor of value/label pairs, pre-filled from the Salesforce picklist. The value is sent to Salesforce; the label is what visitors see. A checkbox with options renders as a checkbox group (submitted as `a;b`, like a multi-select); with no options it is a single on/off box.
- **date, datetime-local** — a **Format** such as `DD/MM/YYYY` or `DD/MM/YYYY HH:mm` (tokens `YYYY MM DD HH mm`). Visitors type the value in that format; leave it blank for the browser's date picker. Salesforce always receives ISO 8601, and date-times are sent in UTC from the visitor's local time.

### 4. Insert an Edge Delivery `sf-form` block

**Insert at cursor** writes a DA authoring table whose first row is the block name `sf-form`. The body cell holds JSON (`entity`, `title`, `submit`, `fields`). In **Content** view:

![Canvas Content view — sf-form JSON block beside the plugin](docs/screenshots/04-insert-sf-form-block.png)

### 5. Authoring preview

Switch to **Layout** view — the same block decorates into the interactive Lead form while you edit.

![Canvas Layout view — rendered Lead form](docs/screenshots/05-canvas-rendered-form.png)

### 6. Published form

On the Edge Delivery preview / live site, visitors see the presentable form (two-column grid, required markers, Salesforce-styled submit).

![Published Lead form on aem.page](docs/screenshots/06-preview-lead-form.png)

### 7. Submit → Salesforce

Submit posts JSON to App Builder `/submit`, which re-reads the published form definition and creates the record. On success the form shows the created record id.

![Form success — Created Lead id](docs/screenshots/07-submit-success.png)

The Lead appears in Salesforce (e.g. Today’s Leads).

![Salesforce Today’s Leads with the new record](docs/screenshots/08-salesforce-lead-created.png)

---

## What you get

- **Settings** — App Builder URL + IMS org ID in da.live `secrets` (no credentials)
- **Load entities / describe** — createable sObjects and fields via App Builder
- **Field picker** — choose fields, HTML types, **Show selected**, and drag-to-reorder; selecting an `sf-form` block reloads its fields in form order
- **Insert `sf-form`** — Edge Delivery authoring table + JSON definition
- **Runtime submit** — creates Salesforce records without exposing secrets on the page

## Architecture

```
Authoring (da.live canvas)
  Plugin → App Builder /entities + /describe → Salesforce

Published site
  sf-form (JSON → HTML form) → App Builder /submit → Salesforce create

Bootstrap refresh token
  Browser → Salesforce authorize → App Builder /oauth-callback → .env
```

## Security

| Endpoint | Caller | Protection |
| --- | --- | --- |
| `/entities`, `/describe` | Authors in the plugin | `require-adobe-auth: true`: the gateway validates the author’s IMS token and membership of the org in `x-gw-ims-org-id`. The action also requires that org to be in `ALLOWED_IMS_ORG_IDS`. |
| `/submit` | Anonymous site visitors | Server-side allowlist, Cloudflare Turnstile, honeypot + minimum fill time, per-IP rate limit. |
| `/oauth-callback` | Admin’s browser, redirected by Salesforce | `SALESFORCE_OAUTH_STATE` must match. |

`/submit` never trusts the entity or field list in the request. The block sends the page URL and the block’s index on the page. The action then:

1. Checks the page origin against `ALLOWED_FORM_ORIGINS` (`*` matches one branch name).
2. Fetches `{page}.plain.html` from that origin (cached 60 seconds) and reads the published `sf-form` JSON.
3. Creates only that definition’s entity, with only its fields. System fields such as `Id`, `OwnerId`, `RecordTypeId`, and `CreatedById` are always dropped.
4. Validates required fields, email format, and picklist values.

When `TURNSTILE_SECRET_KEY` is set, every submission must carry a valid [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/) token. The action verifies it with Cloudflare and checks that it was issued on the submitting page's host; otherwise it returns `403`. The widget uses `interaction-only` appearance, so most visitors never see a challenge.

A filled honeypot or a submission sooner than 2 seconds after render gets a fake success and is dropped. More than `SUBMIT_RATE_LIMIT` submissions per `SUBMIT_RATE_WINDOW_SECONDS` from one IP get `429` with `Retry-After`. Counters are stored in App Builder State; if State is unavailable, each container limits in memory.

Changing what a form can write therefore requires publish rights on the site. A form only submits from a published page on an allowed origin, so the local `aem up` server cannot submit.

Salesforce error details are logged, not returned to visitors.

### Inserted block shape

DA receives an authoring table (first row = block name):

| `sf-form` |
| `{ "entity": "Lead", "title": "Lead form", "submit": "https://…/submit", "fields": [ … ] }` |

On the page that becomes `<div class="sf-form">…</div>`. `blocks/sf-form` parses the JSON and renders the form.

---

## Install

### 1. Clone and run locally

```sh
git clone https://github.com/{owner}/{repo}.git
cd {repo}
npm i
npx -y @adobe/aem-cli up
```

Plugin: `http://localhost:3000/tools/salesforce-entity-bridge/salesforce-entity-bridge.html`

### 2. Deploy App Builder actions

| | |
| --- | --- |
| Package base | `https://{namespace}.adobeioruntime.net/api/v1/web/salesforce-entity-bridge` |
| OAuth callback | `https://{namespace}.adobeio-static.net/api/v1/web/salesforce-entity-bridge/oauth-callback` |

See [`appbuilder/README.md`](appbuilder/README.md). From `appbuilder/`: configure `.env`, then `aio app deploy`.

Do **not** duplicate `Access-Control-*` headers in action responses — Runtime’s gateway already adds CORS. Duplicates become `*,*` and browsers fail with “Failed to fetch”.

### 3. Register the plugin in da.live

1. Open `https://da.live/config#/{owner}/{repo}/`
2. On the **library** sheet, add:

   | title                    | path                                                            | ref |
   | ------------------------ | --------------------------------------------------------------- | --- |
   | Salesforce Entity Bridge | `/tools/salesforce-entity-bridge/salesforce-entity-bridge.html` |     |

   Local development:

   | title                    | path                                                                                | ref   |
   | ------------------------ | ----------------------------------------------------------------------------------- | ----- |
   | Salesforce Entity Bridge | `http://localhost:3000/tools/salesforce-entity-bridge/salesforce-entity-bridge.html` | local |

3. Save. Open **Panels → Extensions → Salesforce Entity Bridge** on a document.

---

## Configure

### App Builder `.env` (secrets)

Copy [`appbuilder/.env.example`](appbuilder/.env.example) to `appbuilder/.env`:

| Variable | Notes |
| --- | --- |
| `SALESFORCE_CONSUMER_KEY` / `SALESFORCE_CONSUMER_SECRET` | Connected App |
| `SALESFORCE_REFRESH_TOKEN` | From `/oauth-callback` |
| `SALESFORCE_INSTANCE_URL` / `SALESFORCE_TOKEN_URL` | Your My Domain |
| `SALESFORCE_OAUTH_SCOPE` | `api refresh_token` |
| `SALESFORCE_CALLBACK_URL` / `SALESFORCE_OAUTH_STATE` | Must match the Connected App |
| `ALLOWED_IMS_ORG_IDS` | IMS orgs whose authors may call `/entities` and `/describe` |
| `ALLOWED_FORM_ORIGINS` | e.g. `https://*--{repo}--{owner}.aem.page,https://*--{repo}--{owner}.aem.live` |
| `SUBMIT_RATE_LIMIT` / `SUBMIT_RATE_WINDOW_SECONDS` | Default 5 per 60 seconds |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile secret. When set, `/submit` requires a valid token |

### Cloudflare Turnstile

1. In the Cloudflare dashboard, open **Turnstile → Add widget**. Add the hostnames `main--{repo}--{owner}.aem.page`, `main--{repo}--{owner}.aem.live`, and your production domain, and choose **Managed** mode.
2. Put the **secret key** in `TURNSTILE_SECRET_KEY` and redeploy (`aio app deploy`).
3. Put the **site key** in the plugin **Settings → Turnstile site key**. New forms embed it as `turnstileSiteKey`. For forms inserted before then, add a `turnstile-site-key` row to the page metadata, or to bulk metadata for the whole site.
4. Republish pages with forms.

Deploy the secret only after the site key is on every published form; until then, those forms cannot submit.

### OAuth scope

In the Connected App, select only **Manage user data via APIs (api)** and **Perform requests at any time (refresh_token, offline_access)**. Then re-authorize so the refresh token carries the narrow scope (see [`appbuilder/README.md`](appbuilder/README.md)). The callback response shows the granted `scope`. Existing refresh tokens keep the scope they were issued with until you re-authorize.

### Plugin settings (da.live `secrets` sheet)

| Key | Value |
| --- | --- |
| `sf.app-builder-url` | Package base URL ending in `/salesforce-entity-bridge` |
| `sf.ims-org-id` | IMS org of the App Builder project, e.g. `XXXX@AdobeOrg` |
| `sf.turnstile-site-key` | Public Cloudflare Turnstile site key (optional) |
| `sf.entities` | Comma-separated entities to offer, e.g. `Lead, Account` (optional; blank loads every createable entity) |

Saving Settings removes credential rows written by earlier versions (`sf.client-secret`, `sf.refresh-token`, …). If your config ever held them, rotate the Connected App secret and revoke the refresh token in Salesforce.

---

## Use

1. **Settings** → save App Builder URL + IMS org ID → **Test connection**
2. **Load entities** → pick an sObject (e.g. Lead)
3. Select fields / HTML types → optional title → **Build form**
4. **Insert at cursor** (Edge Delivery `sf-form` table)
5. Preview / publish → visitors submit → Salesforce record created

---

## Develop

```sh
npx -y @adobe/aem-cli up   # http://localhost:3000
npm run lint
```

| Path | Role |
| ---- | ---- |
| `tools/salesforce-entity-bridge/` | Experience Workspace plugin (`sendHTML` inserts the block) |
| `blocks/sf-form/` | Parses JSON → presentable form + submit |
| `appbuilder/` | `/entities`, `/describe`, `/submit`, `/oauth-callback` |
| `docs/screenshots/` | README walkthrough captures |

SDK: `getSelection`, `sendHTML`. See [Developing apps & plugins](https://docs.da.live/developers/guides/developing-apps-and-plugins).

## Edge Delivery docs

1. [Developer Tutorial](https://www.aem.live/developer/tutorial)
2. [The Anatomy of a Project](https://www.aem.live/developer/anatomy-of-a-project)
3. [Markup, Sections, Blocks, and Auto Blocking](https://www.aem.live/developer/markup-sections-blocks)
