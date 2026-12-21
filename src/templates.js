/**
 * HTML templates.
 *
 * Ported from gfjproxy/templates/ (index.html, health.html, stats.html,
 * keyring.html). Jinja rendering is replaced with plain functions; all
 * interpolated values are HTML-escaped.
 */

///////////////////////////////////////////////////////////////////////////////

export function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const HEAD_SNIPPET = (title) => `<head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="apple-mobile-web-app-title" content="${escapeHtml(title)}" />
    <link rel="apple-touch-icon" sizes="180x180" href="/static/apple-touch-icon.png" />
    <link rel="icon" type="image/png" href="/static/favicon-96x96.png" sizes="96x96" />
    <link rel="icon" type="image/svg+xml" href="/static/favicon.svg" />
    <link rel="icon" type="image/x-icon" href="/favicon.ico" />
    <link rel="manifest" href="/static/site.webmanifest" />
    <link rel="stylesheet" href="/static/index.css" />
    <title>${escapeHtml(title)}</title>
  </head>`;

///////////////////////////////////////////////////////////////////////////////

export function renderIndex({ admin, announcement, title, version }) {
  const announcementHtml = announcement
    ? `      <p>${escapeHtml(announcement)}</p>
      <hr />
`
    : "";

  return `<!doctype html>
<html lang="en">
  ${HEAD_SNIPPET(title)}
  <body>
    <div align="center">
      <img src="/static/gfjproxy.png" />
      <h1>${escapeHtml(title)}</h1>
      <h2>Google AI Studio Proxy for JanitorAI</h2>
      <p style="font-style: italic">Hosted by ${escapeHtml(admin)}</p>
      <hr />
${announcementHtml}      <img src="/static/guide-1.png" alt="Open a chat, open API Settings, select Proxy and then Add Configuration." />
      <img src="/static/guide-2.png" alt="Put a Gemini 2.5 model in Model Name (preview models work too), add the Proxy URL, your API Key, then press Save twice (to help with network errors)." />
      <img src="/static/guide-3.png" alt="You must first Save and reload before you test a different URL. Make sure it's Active before reload. Press Test and wait a bit. If you get “Valid API Key. Configuration works!” then you are good to go. If you get “Network error. Try again later!” then try: Edit, Save Changes, Edit, Save Changes, Save Settings, reload and test again. Doing Edit/Save twice seems to work." />
      <hr />
      <pre>${escapeHtml(version)}</pre>
    </div>
  </body>
</html>`;
}

///////////////////////////////////////////////////////////////////////////////

function formatInt(value) {
  return Math.trunc(value).toLocaleString("en-US");
}

function healthRow(label, value) {
  return `    <tr>
      <th scope="row">${escapeHtml(label)}</th>
      <td>${escapeHtml(value)}</td>
    </tr>`;
}

export function renderHealth({ health, title, url }) {
  const rows = Object.entries(health).map(([key, value]) => {
    if (typeof value === "string") {
      return healthRow(key, value);
    }
    if (key === "bandwidth" || key === "bwarning") {
      if (value > 9999) {
        return healthRow(key, `${formatInt(value / 1024)} GB`);
      }
      return healthRow(key, `${formatInt(value)} MB`);
    }
    if (key === "cooldown" || key === "uptime") {
      return healthRow(key, `${formatInt(value)} s`);
    }
    return healthRow(key, formatInt(value));
  });

  return `<!doctype html>
<html lang="en">
  ${HEAD_SNIPPET(title)}
  <body>
    <a href="${escapeHtml(url)}">${escapeHtml(url)}</a>
    <table class="health">
${rows.join("\n")}
    </table>
  </body>
</html>`;
}

///////////////////////////////////////////////////////////////////////////////

function renderStatHierarchy(latestStats) {
  const statRow = (name, key) =>
    `        <div class="stats-row" title="${escapeHtml(key)}">
          <dt>${escapeHtml(name)}</dt>
          <dd>${formatInt(latestStats?.[key] ?? 0)}</dd>
        </div>`;

  return `      <dl>
        ${statRow("Total", "g")} ${statRow("Succeeded", "g.succeeded")} ${statRow("Failed", "g.failed")}
        <dl>
          ${statRow("4xx - Client", "g.failed.client")}
          <dl>
            ${statRow("Invalid", "g.failed.client.invalid")} ${statRow("Denied", "g.failed.client.denied")} ${statRow("Quota", "g.failed.client.quota")}
            <dl>
              ${statRow("Quota exceeded", "g.failed.client.quota.violation")} ${statRow("Resource exhausted", "g.failed.client.quota.unknown")}
            </dl>
            ${statRow("Unknown", "g.failed.client.unknown")}
          </dl>
          ${statRow("5xx - Server", "g.failed.server")}
          <dl>
            ${statRow("Overloaded", "g.failed.server.overloaded")} ${statRow("Timed out", "g.failed.server.time_out")} ${statRow("Internal error", "g.failed.server.internal")}
          </dl>
          ${statRow("Unknown", "g.failed.unknown")}
        </dl>
        ${statRow("Blocked/Empty", "g.rejected")}
        <dl>
          ${statRow("STOP", "g.rejected.STOP")} ${statRow("PROHIBITED_CONTENT", "g.rejected.PROHIBITED_CONTENT")} ${statRow("OTHER", "g.failed.rejected.OTHER")} ${statRow("UNKNOWN", "g.rejected.UNKNOWN")}
        </dl>
      </dl>`;
}

export function renderStats({ title, url, statistics, statsBegin, statsEnd, latestStats }) {
  const latestStat = (key) => formatInt(latestStats?.[key] ?? 0);

  const rawLines = Object.entries(latestStats ?? {})
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .filter(([, value]) => value > 0)
    .map(([, value]) => `\n${String(formatInt(value)).padStart(8)} `)
    .join("");

  // Serialize statistics safely for embedding inside a <script> tag
  const statisticsJson = JSON.stringify(statistics).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="en">
  ${HEAD_SNIPPET(title)}
  <body>
    <h1>Statistics</h1>
    <a href="${escapeHtml(url)}">${escapeHtml(url)}</a>
    <pre>${escapeHtml(statsBegin)} -- ${escapeHtml(statsEnd)}</pre>
    <hr />
    <h2>Requests</h2>
    <h3>Last 30 Minutes</h3>
    <table>
      <thead>
        <th scope="col"></th>
        <th scope="col">Generate<br />Reply</th>
        <th scope="col">Enhance<br />Message</th>
        <th scope="col">Auto<br />Summary</th>
        <th scope="col">Proxy<br />Test</th>
      </thead>
      <tbody>
        <tr>
          <th scope="row">Total</th>
          <td>${latestStat("r.message")}</td>
          <td>${latestStat("r.enhance")}</td>
          <td>${latestStat("r.summary")}</td>
          <td>${latestStat("r.test")}</td>
        </tr>
        <tr>
          <th scope="row">Succeeded</th>
          <td>${latestStat("r.message.succeeded")}</td>
          <td>${latestStat("r.enhance.succeeded")}</td>
          <td>${latestStat("r.summary.succeeded")}</td>
          <td>${latestStat("r.test.succeeded")}</td>
        </tr>
        <tr>
          <th scope="row">Failed</th>
          <td>${latestStat("r.message.failed")}</td>
          <td>${latestStat("r.enhance.failed")}</td>
          <td>${latestStat("r.summary.failed")}</td>
          <td>${latestStat("r.test.failed")}</td>
        </tr>
      </tbody>
    </table>
    <h2>Responses</h2>
    <div id="chartG" class="chart-container"></div>
    <h3>Last 30 Minutes</h3>
    <div class="stats-hierarchy">
${renderStatHierarchy(latestStats)}
    </div>
    <hr />
    <h2>Raw Data</h2>
    <h3>Last 30 Minutes</h3>
    <pre>${rawLines}
    </pre>
    <script
      src="https://cdn.jsdelivr.net/npm/chart.js@4.5.1/dist/chart.umd.min.js"
      integrity="sha256-SERKgtTty1vsDxll+qzd4Y2cF9swY9BCq62i9wXJ9Uo="
      crossorigin="anonymous"
    ></script>
    <script type="application/json" id="statistics">
      ${statisticsJson}
    </script>
    <script>
      const rawData = JSON.parse(document.getElementById("statistics").innerHTML);

      const timestamps = Object.keys(rawData).slice(0, -1).sort();
      const labels = timestamps.map((ts) => ts.slice(18));

      const getData = (key) => timestamps.map((ts) => rawData[ts][key] || 0);

      const canvas = document.createElement("canvas");

      document.getElementById("chartG").appendChild(canvas);

      const chart = new Chart(canvas, {
        type: "line",
        data: {
          labels: labels,
          datasets: [
            {
              label: "Failed",
              data: getData("g.failed"),
              backgroundColor: "rgba(255, 99, 132)",
              fill: true,
            },
            {
              label: "Rejected",
              data: getData("g.rejected"),
              backgroundColor: "rgba(255, 205, 86)",
              fill: true,
            },
            {
              label: "Succeeded",
              data: getData("g.succeeded"),
              backgroundColor: "rgba(75, 192, 192)",
              fill: true,
            },
          ],
        },
        options: {
          responsive: true,
          scales: {
            x: {
              grid: {
                color: "#606060",
              },
            },
            y: {
              stacked: true,
              grid: {
                color: "#606060",
              },
            },
          },
          pointStyle: false,
          interaction: {
            intersect: false,
            mode: "index",
          },
          plugins: {
            legend: {
              labels: {
                color: "#c7bfbf",
              },
            },
          },
        },
      });
    </script>
  </body>
</html>`;
}

///////////////////////////////////////////////////////////////////////////////

export function renderKeyring({ title, url, placeholder }) {
  return `<!doctype html>
<html lang="en">
  ${HEAD_SNIPPET(title)}
  <body>
    <h1>${escapeHtml(title)}</h1>
    <a href="${escapeHtml(url)}">${escapeHtml(url)}</a>
    <form id="api-form" class="card gap-1-25">
      <fieldset class="form-group">
        <legend>Drag and drop or paste your Gemini CLI credentials</legend>
        <div class="input-wrapper">
          <label for="creds">Raw JSON data (values can be in any order):</label>
          <textarea
            id="creds"
            name="creds"
            class="input-text"
            rows="8"
            placeholder="${escapeHtml(placeholder)}"
            spellcheck="false"
            required
          ></textarea>
        </div>
      </fieldset>
      <fieldset class="form-group">
        <div class="input-wrapper">
          <label for="model">Model for validation:</label>
          <input
            id="model"
            name="model"
            class="input-text"
            type="text"
            placeholder="gemini-..."
            value="gemini-2.5-flash-lite"
            spellcheck="false"
            required
          />
        </div>
      </fieldset>
      <hr />
      <fieldset class="form-group">
        <button id="submit" type="submit" class="submit-btn">Create API Key</button>
      </fieldset>
    </form>
    <div id="api-result" class="card hidden!">
      <p>Your API key is:</p>
      <pre id="api-result-data">undefined</pre>
      <p>
        This API key is unique to this proxy (<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>) and will not work
        on others. If you switch to another proxy, you will have to create a new API key for it.
      </p>
    </div>
    <div id="api-error" class="card hidden!">
      <p id="api-error-message" style="color: #f86a6a">Error.</p>
      <p id="api-error-extra" class="hidden!" style="color: #f86a6a">Error.</p>
    </div>
    <script>
      const formElement = document.getElementById("api-form");
      const credsElement = document.getElementById("creds");
      const modelElement = document.getElementById("model");
      const submitButtonElement = document.getElementById("submit");
      const resultElement = document.getElementById("api-result");
      const resultDataElement = document.getElementById("api-result-data");
      const errorElement = document.getElementById("api-error");
      const errorMessageElement = document.getElementById("api-error-message");
      const errorExtraElement = document.getElementById("api-error-extra");

      // --- DRAG AND DROP SUPPORT START ---

      // Prevent default behavior (Prevent file from being opened in the browser tab)
      ["dragenter", "dragover", "dragleave", "drop"].forEach((eventName) => {
        credsElement.addEventListener(
          eventName,
          (e) => {
            e.preventDefault();
            e.stopPropagation();
          },
          false,
        );
      });

      // Highlight the textarea when a file is hovered over it
      ["dragenter", "dragover"].forEach((eventName) => {
        credsElement.addEventListener(
          eventName,
          () => {
            credsElement.style.border = "3px dashed #7f5ad588";
            credsElement.style.backgroundColor = "#24283a";
          },
          false,
        );
      });

      // Remove the highlight when the file is dragged away or dropped
      ["dragleave", "drop"].forEach((eventName) => {
        credsElement.addEventListener(
          eventName,
          () => {
            credsElement.style.border = "";
            credsElement.style.backgroundColor = "";
          },
          false,
        );
      });

      // Handle the file drop
      credsElement.addEventListener(
        "drop",
        (e) => {
          const files = e.dataTransfer.files;
          if (files && files.length > 0) {
            const file = files[0];
            const reader = new FileReader();

            // Once the file is read, populate the textarea
            reader.onload = (event) => {
              credsElement.value = event.target.result;
            };

            // Read the file as text
            reader.readAsText(file);
          }
        },
        false,
      );

      // --- DRAG AND DROP SUPPORT END ---

      formElement.onsubmit = async (event) => {
        event.preventDefault();

        submitButtonElement.disabled = true;
        resultElement.classList.add("hidden!");
        errorElement.classList.add("hidden!");

        try {
          const response = await fetch("/keyring/api", {
            method: "POST",
            body: JSON.stringify({
              creds: JSON.parse(credsElement.value),
              credsType: "gemini_cli",
              model: modelElement.value,
            }),
            headers: {
              "Content-Type": "application/json",
            },
          });

          const result = await response.json();
          if (result.error) {
            if (result.extra) {
              if (result.extra.startsWith("Verify your account: ")) {
                const url = result.extra.replace("Verify your account: ", "");
                const anchor = document.createElement("a");
                anchor.href = url;
                anchor.style.wordBreak = "break-all";
                anchor.textContent = url;

                errorExtraElement.textContent = "Verify your account and try again:";
                errorExtraElement.appendChild(document.createElement("br"));
                errorExtraElement.appendChild(anchor);
              } else {
                errorExtraElement.textContent = result.extra;
              }
              errorExtraElement.classList.remove("hidden!");
            } else {
              errorExtraElement.classList.add("hidden!");
            }

            throw new Error(result.error);
          }

          resultElement.classList.remove("hidden!");
          resultDataElement.textContent = result.value;
        } catch (error) {
          errorElement.classList.remove("hidden!");
          errorMessageElement.textContent = error.message;
        }

        submitButtonElement.disabled = false;
      };
    </script>
  </body>
</html>`;
}
