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

Before you start, deploy the App Builder actions and fill in `appbuilder/.env` (see [Install](#install) and [Configure](#configure)).

### 1. Register the plugin

In da.live, open **Config → Extensions → Plugins** for the site (`https://da.live/config/edit?tab=plugins#/{owner}/{repo}`) and **Add plugin** with the title `Salesforce Entity Bridge` and the path `/tools/salesforce-entity-bridge/salesforce-entity-bridge.html`.

![da.live Config — Extensions → Plugins with Salesforce Entity Bridge listed](docs/screenshots/01-register-plugin.png)

### 2. Open the plugin

Open a page in the canvas (`https://da.live/canvas#/{owner}/{repo}/form`) and choose **Panels → Extensions → Salesforce Entity Bridge**.

![Canvas Panels menu — Extensions → Salesforce Entity Bridge](docs/screenshots/02-open-plugin.png)

The panel has two steps, **1. Entity** and **2. Fields**, followed by the form title, the messages, and **Build form**. Until the settings are saved, it shows a notice and **Load entities** is disabled.

![Plugin panel before any entity is loaded](docs/screenshots/03-plugin-panel.png)

### 3. Configure settings

Open **Settings** and fill in:

| Setting | Required | Notes |
| --- | --- | --- |
| **App Builder base URL** | Yes | Package URL that exposes `/entities`, `/describe`, and `/submit`. Must be an `https://….adobeioruntime.net` or `….adobeio-static.net` address. |
| **IMS org ID** | Yes | The Adobe org that owns the App Builder project, e.g. `XXXX@AdobeOrg`. Authors must belong to it. |
| **Turnstile site key** | No | Public Cloudflare Turnstile key embedded in new forms. See [Cloudflare Turnstile](#cloudflare-turnstile). |
| **Entities** | No | Comma-separated API names or labels to offer, e.g. `Lead, Account`. Blank loads every createable entity. |

**Save** stores these for everyone in the org, in the da.live config (`secrets` sheet). None of them is secret. **Test connection** checks the values in the form (saved or not) by listing createable sObjects through Runtime with your Adobe sign-in.

![Settings — Test connection reports 2 createable entities](docs/screenshots/04-settings.png)

### 4. Load entities and pick one

Back in the panel, **Load entities**. If **Entities** is set in Settings, only those are listed, and any that Salesforce does not report as createable are named in the status message. Use the filter box to narrow a long list.

![Entities loaded — Account and Lead](docs/screenshots/05-load-entities.png)

### 5. Choose fields

Select **Lead**. Its createable fields are listed with the required ones already ticked. Tick the fields to include and change the HTML type where needed.

- **Select required**, **Select all**, and **Clear** change the ticks in bulk.
- **Show selected** lists only the ticked fields, which makes reordering easier; the button then reads **Show all**.
- Drag the **☰** handle to order fields, or focus it and press the up/down arrow keys.

![Lead selected — First Name, Last Name, Company and Email ticked](docs/screenshots/06-select-fields.png)

Selected fields show extra settings under the row, depending on the HTML type:

- **checkbox, select, select-multiple** — an **Options** editor of value/label pairs, pre-filled from the Salesforce picklist. The value is sent to Salesforce; the label is what visitors see. A checkbox with options renders as a checkbox group (submitted as `a;b`, like a multi-select); with no options it is a single on/off box.
- **date, datetime-local** — a **Format** such as `DD/MM/YYYY` or `DD/MM/YYYY HH:mm` (tokens `YYYY MM DD HH mm`). Visitors type the value in that format; leave it blank for the browser's date picker. Salesforce always receives ISO 8601, and date-times are sent in UTC from the visitor's local time.

### 6. Set the title and messages

Under the field list, set the **Form title**, and optionally the **Success message** and **Failed message** that visitors see after submitting. Blank, the form says "Thank you. Your submission was received." on success and shows the reason from App Builder on failure. A failed message replaces that reason, except where the visitor can fix the problem (a rejected value, too many attempts): then the reason follows your message.

![Show all active — four fields, form title, success and failed messages](docs/screenshots/07-title-and-messages.png)

### 7. Build and insert the form

Place the cursor where the form should go and choose **Build form**. A **Ready to insert** summary appears with **Insert at cursor**. With content selected on the page, the buttons are **Replace selection** and **Insert after selection** instead.

![Ready to insert — Lead: 4 fields (2 required), Insert at cursor](docs/screenshots/08-ready-to-insert.png)

The plugin writes a DA authoring table whose first row is the block name `sf-form`. The body cell holds JSON (`entity`, `title`, `submit`, `fields`, plus `successMessage`, `errorMessage`, and `turnstileSiteKey` when they are set). In **Content** view:

![Canvas Content view — the sf-form block and its JSON definition](docs/screenshots/09-content-view.png)

### 8. Check the form in Layout view

Switch to **Layout** view — the same block decorates into the Lead form while you edit. In the editor the form is display-only: Turnstile is not loaded and **Submit** is disabled, with a note to preview or publish the page to try it.

![Canvas Layout view — rendered Lead form with the editing note](docs/screenshots/10-layout-view.png)

To change a form already on the page, select its block. The plugin loads the entities if needed, highlights the form's entity, and restores its title, messages, and fields, ticked and in the same order as the form. Edit, **Build form** again, and choose **Replace selection**.

### 9. Preview and publish

Open **Send** and choose **Preview** or **Preview & Publish**, then **Update**. A form only submits from a previewed or published page on an origin in `ALLOWED_FORM_ORIGINS`.

![Send menu — Preview and Preview & Publish](docs/screenshots/11-preview-and-publish.png)

### 10. Published form

On the Edge Delivery preview / live site, visitors see the form in a two-column grid with required markers. It uses the site's design tokens and global button styles, so it follows the site theme. The Turnstile check runs once the form is on screen, and **Submit** stays disabled until it passes.

![Published Lead form on aem.page — Turnstile passed, Submit enabled](docs/screenshots/12-published-form.png)

![Published Lead form filled in](docs/screenshots/13-form-filled.png)

### 11. Submit → Salesforce

Submit posts JSON to App Builder `/submit`, which re-reads the published form definition and creates the record. On success the form clears, the Turnstile widget is put away, and the success message is shown. If Salesforce rejects a value, the message names the affected fields by their form labels.

![Form after submitting — "Submission successful"](docs/screenshots/14-submit-success.png)

To confirm the submission, open **Leads → Today’s Leads** in Salesforce: the new Lead is listed with the name, company, and email entered in the form.

![Salesforce Today’s Leads — John Doe, The Demo Company, jdoe@example.demo](docs/screenshots/15-salesforce-lead-created.png)

---

## What you get

- **Settings** — App Builder URL, IMS org ID, Turnstile site key, and entity list in da.live `secrets` (no credentials)
- **Load entities / describe** — createable sObjects and fields via App Builder, optionally limited to the entities in Settings
- **Field picker** — choose fields, HTML types, options and date formats; **Select required / Select all / Clear**, **Show selected**, and drag-to-reorder; selecting an `sf-form` block reloads its fields in form order
- **Insert `sf-form`** — Edge Delivery authoring table + JSON definition, inserted at the cursor or in place of the selection
- **Runtime submit** — creates Salesforce records without exposing secrets on the page, behind Turnstile, a honeypot, and a rate limit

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
| `/oauth-callback` | Admin’s browser, redirected by Salesforce | `SALESFORCE_OAUTH_STATE` (16+ characters, compared in constant time) must match. One-time setup: remove the action from `app.config.yaml` and redeploy once the refresh token is stored. |

`/submit` never trusts the entity or field list in the request. The block sends the page URL and the block’s index on the page. The action then:

1. Checks the page origin against `ALLOWED_FORM_ORIGINS` (`*` matches one branch name), and the browser's `Origin` header against it and the form URL. Production should list only `.aem.live` and custom domains.
2. Fetches `{page}.plain.html` from that origin (cached 60 seconds) and reads the published `sf-form` JSON.
3. Creates only that definition’s entity, with only its fields. System fields such as `Id`, `OwnerId`, `RecordTypeId`, and `CreatedById` are always dropped.
4. Validates required fields, email format, and picklist values.

Which entities authors are offered is set in the plugin **Settings → Entities**, and `/submit` creates the entity of the published form. To cap a deployment on the server as well, set the optional `ALLOWED_ENTITIES`: `/submit` then only creates those entities, and `/entities` and `/describe` only expose them, whatever a page or the Settings say.

Every submission must carry a valid [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/) token. The action verifies it with Cloudflare and checks that it was issued on the submitting page's host; otherwise it returns `403`. The widget is shown above the submit button and runs its check as soon as the form renders. **Submit** stays disabled until the check passes, so a form cannot be submitted unverified. After a successful submission the widget is hidden and does not run again; it reappears and re-checks only when the visitor starts filling in the form for another submission, or straight away if a submission fails and can be retried.

A filled honeypot or a submission sooner than 2 seconds after render gets a fake success and is dropped. More than `SUBMIT_RATE_LIMIT` submissions per `SUBMIT_RATE_WINDOW_SECONDS` from one IP get `429` with `Retry-After`. Counters are stored in App Builder State; if State is unavailable, each container limits in memory.

Changing what a form can write therefore requires publish rights on the site. A form only submits from a published page on an allowed origin, so the local `aem up` server cannot submit.

Salesforce error messages and codes are logged, not returned to visitors. When Salesforce rejects a record with a `400`, the response names only the rejected fields that belong to the form, by their published labels; any other failure returns a generic message.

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

1. Open **Config → Extensions → Plugins** for the site: `https://da.live/config/edit?tab=plugins#/{owner}/{repo}`
2. **Add plugin**:

   | Title                    | Path                                                            | Ref |
   | ------------------------ | --------------------------------------------------------------- | --- |
   | Salesforce Entity Bridge | `/tools/salesforce-entity-bridge/salesforce-entity-bridge.html` |     |

   Local development:

   | Title                    | Path                                                                                | Ref   |
   | ------------------------ | ----------------------------------------------------------------------------------- | ----- |
   | Salesforce Entity Bridge | `http://localhost:3000/tools/salesforce-entity-bridge/salesforce-entity-bridge.html` | local |

   **Open sheet** shows the same rows on the config's library sheet, where they can also be edited.

3. Open **Panels → Extensions → Salesforce Entity Bridge** on a document (see [Walkthrough](#walkthrough)).

---

## Configure

### App Builder `.env` (secrets)

Copy [`appbuilder/.env.example`](appbuilder/.env.example) to `appbuilder/.env`:

![appbuilder/.env.example](docs/screenshots/env-example.png)

| Variable | Notes |
| --- | --- |
| `SALESFORCE_CONSUMER_KEY` / `SALESFORCE_CONSUMER_SECRET` | From the [Salesforce Connected App](#salesforce-connected-app) |
| `SALESFORCE_REFRESH_TOKEN` | From `/oauth-callback` |
| `SALESFORCE_INSTANCE_URL` / `SALESFORCE_TOKEN_URL` | Your My Domain |
| `SALESFORCE_AUTHORIZATION_URL` | Authorize endpoint used to get the refresh token |
| `SALESFORCE_API_VERSION` | Default `v59.0` |
| `SALESFORCE_OBJECT_NAME` | Optional. An sObject to list first in the picker, e.g. `Lead` |
| `SALESFORCE_OAUTH_SCOPE` | `api refresh_token` |
| `SALESFORCE_CALLBACK_URL` | Must match a **Callback URL** of the [Connected App](#salesforce-connected-app) |
| `SALESFORCE_OAUTH_STATE` | A random value you choose; `/oauth-callback` rejects any other `state` |
| `ALLOWED_IMS_ORG_IDS` | IMS orgs whose authors may call `/entities` and `/describe` |
| `ALLOWED_FORM_ORIGINS` | e.g. `https://*--{repo}--{owner}.aem.page,https://*--{repo}--{owner}.aem.live` |
| `SUBMIT_RATE_LIMIT` / `SUBMIT_RATE_WINDOW_SECONDS` | Default 5 per 60 seconds |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile secret. `/submit` requires a valid token and refuses to run without it |
| `ALLOW_INSECURE_SUBMIT` | Dev only: `true` accepts submissions without Turnstile |
| `ALLOWED_ENTITIES` | Optional server-side cap: comma-separated sObjects the integration may describe and create. Empty means no cap; the entity list comes from the plugin Settings |

### Salesforce Connected App

The consumer key, consumer secret, and callback URL all come from one Connected App in Salesforce **Setup**. Create it under **App Manager → New Connected App** if you do not have one.

**Consumer key and secret**

1. In **Setup**, open **App Manager**, find the Connected App, and choose **View** from its row menu.
2. Under **API (Enable OAuth Settings)**, choose **Manage Consumer Details** and verify your identity when asked.
3. Copy **Consumer Key** into `SALESFORCE_CONSUMER_KEY` and **Consumer Secret** into `SALESFORCE_CONSUMER_SECRET` in `appbuilder/.env`.

![Manage Connected Apps — Consumer Details with the Consumer Key and Consumer Secret](docs/screenshots/sf-consumer-details.png)

**Generate** and **Apply** under **Staged Consumer Details** rotate the key and secret. After applying, update `.env`, redeploy, and re-authorize to get a new refresh token.

**Callback URL**

1. In **App Manager**, choose **Edit** from the Connected App's row menu.
2. Under **API (Enable OAuth Settings)**, tick **Enable OAuth Settings** and enter the App Builder OAuth callback in **Callback URL**, one URL per line:

   ```
   https://{namespace}.adobeio-static.net/api/v1/web/salesforce-entity-bridge/oauth-callback
   https://{namespace}.adobeioruntime.net/api/v1/web/salesforce-entity-bridge/oauth-callback
   ```

3. **Save**. Salesforce can take up to 10 minutes to apply the change.

![Manage Connected Apps — Enable OAuth Settings and the Callback URL](docs/screenshots/sf-callback-url.png)

`SALESFORCE_CALLBACK_URL` in `.env` must be exactly one of the URLs listed here, or Salesforce rejects the authorization with `redirect_uri_mismatch`. The scopes are set on the same page; see [OAuth scope](#oauth-scope).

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

1. **Settings** → App Builder URL + IMS org ID (optionally Turnstile site key and Entities) → **Test connection** → **Save**
2. **Load entities** → pick an sObject (e.g. Lead)
3. Select fields / HTML types → order them → optional title, success and failed messages → **Build form**
4. **Insert at cursor**, or **Replace selection** to update a form already on the page
5. Preview / publish → visitors submit → Salesforce record created

---

## Develop

```sh
npx -y @adobe/aem-cli up   # http://localhost:3000
npm run lint
(cd appbuilder && npm test) # App Builder action tests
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
