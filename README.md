# Light Bill Calculator

A private, mobile-first shared electricity bill calculator. Calculations and PNG generation run entirely in the browser; readings are never uploaded. The Go server embeds the compiled React application in one deployable binary.

## Prerequisites and local use

- Go 1.27 or newer
- Node.js 22 or newer
- pnpm 10

```sh
cd web
pnpm install --frozen-lockfile
pnpm dev
```

Vite normally opens at `http://localhost:5173`. To exercise the production path:

```sh
make build
./bin/light-bill
```

Open `http://localhost:8080`. Set `ADDR=127.0.0.1:9000` to change the listener.

## Test and build

```sh
make test
make build
cd web && pnpm exec playwright install chromium webkit
cd web && pnpm test:e2e
```

The browser binaries are an optional one-time download. The suite targets desktop Chromium, a mobile viewport, and WebKit.

## Accounting and privacy

Inputs remain decimal strings and are evaluated with `decimal.js`; money is converted to integer kobo using HALF_UP rounding. The bill-wide energy subtotal is rounded to kobo, then allocated to units by usage before integer-kobo charges are added. Energy and shared charges use largest-remainder allocation in stable row order, so allocations reconcile exactly. The default total is the sum of row values.

The optional nearest-₦100 policy is applied last to each unit's energy-plus-extras amount. Its pre-rounding total and adjustment remain visible. Payments never change the billed grand total.

For the supplied sample, exact decimal arithmetic gives `62.3 × 227.27 = 14,158.921`, displayed as ₦14,158.92. The specification's printed ₦14,159.921 figure is arithmetically ₦1 higher; the app preserves the stated tariff formula rather than introducing an unexplained charge.

Edits are saved on this device using the versioned localStorage key `light-bill:draft:v1`; corrupt or unfamiliar versions are ignored. Clear Draft removes only that key. Vercel deployments can collect page-usage analytics when Web Analytics is enabled. The app uses no database or accounts.

Start next month archives the current bill on this device and carries forward the unit names, current readings as previous readings, tariff, and rounding policy. Payments and extra charges start fresh. The next billing period follows a month and year such as November 2026 or 2026-11. For other period labels, the app proposes the month after the current calendar month and shows it before confirmation. Bill history has its own local storage key and lets you reopen or delete individual entries.

Import fills a bill from pasted text or a `.txt`, `.csv`, `.tsv`, `.json` or Markdown file, parsed in the browser and never uploaded. It recognises one unit per line (`Shop 1: new 18.4, old 11.9, paid 1500`, `Shop 2 632.7 621.8`), tables with header rows such as Tenant/Previous/Current/Paid, lines for the rate, billing period and rounding, and extra charges (`Service charge 1000 per unit`, `Diesel 6000 by consumption`, `Repair 2500 for Shop 2`). A preview lists what will change and any lines it could not read. Fill current bill updates units with matching names and adds the rest; Replace bill keeps only the imported units. A complete bill JSON file opens as-is. Images and PDFs are not read; copy their text or save the sheet as CSV.

Use the unit checkboxes on a charge to limit which units pay it. Include all units also includes units added later. Single-unit charges use the Target unit menu.

## Deploy without Docker

Run `make build`, copy `bin/light-bill` to a Linux host, and run it under systemd or a host process manager. Cross-compile with:

```sh
GOOS=linux GOARCH=amd64 go build -trimpath -o bin/light-bill-linux ./cmd/server
```

Place Caddy, nginx, or a managed host in front for TLS and proxy to `127.0.0.1:8080`. Use `GET /healthz` for health checks and preserve response caching headers. Hashed assets cache for one year while `index.html` stays fresh.

The financial engine is in `web/src/lib`; the Go host is in `internal/server`. Large images lower pixel density automatically to stay under roughly 28 megapixels. Printing uses the clean export layout and can be saved as PDF.
