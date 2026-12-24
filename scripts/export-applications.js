// only for recuitment exports

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { createClient } = require("@sanity/client");

// Load .env.local without requiring extra dependencies
function loadEnvLocal() {
  const envPath = path.join(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;

  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) continue;

    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return "";
  let str = String(value);

  // Prevent spreadsheet formula injection
  if (str.startsWith("=")) {
    str = `'${str}`;
  }

  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function sanitizeFilename(name) {
  return (
    String(name || "Unknown")
      .trim()
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
      .replace(/\s+/g, "_")
      .slice(0, 80) || "Unknown"
  );
}

function formatDate(isoString) {
  if (!isoString) return "";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return isoString;
  return d.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function buildCsv(rows, questionColumns) {
  const fixedHeaders = [
    "Submitted At",
    "Department",
    "Name",
    "Email",
    "Status",
  ];
  const headers = [...fixedHeaders, ...questionColumns];

  const lines = [headers.map(escapeCsvCell).join(",")];

  for (const app of rows) {
    const answerMap = new Map();
    if (Array.isArray(app.answers)) {
      for (const ans of app.answers) {
        const q = (ans?.question || "").trim();
        if (!q) continue;
        const val = ans?.imageUrl || ans?.textAnswer || "";
        // If duplicate question text appears in one submission, append cleanly
        if (answerMap.has(q)) {
          answerMap.set(q, `${answerMap.get(q)} | ${val}`);
        } else {
          answerMap.set(q, val);
        }
      }
    }

    const rowValues = [
      formatDate(app._createdAt),
      app.department || "Unknown",
      app.name || "",
      app.email || "",
      app.status || "Pending",
      ...questionColumns.map((q) => answerMap.get(q) || ""),
    ];

    lines.push(rowValues.map(escapeCsvCell).join(","));
  }

  // UTF-8 BOM so Microsoft Excel renders Unicode/special chars cleanly
  return "\uFEFF" + lines.join("\r\n");
}

function collectQuestionColumns(rows) {
  const seen = new Set();
  const ordered = [];
  for (const app of rows) {
    if (!Array.isArray(app.answers)) continue;
    for (const ans of app.answers) {
      const q = (ans?.question || "").trim();
      if (q && !seen.has(q)) {
        seen.add(q);
        ordered.push(q);
      }
    }
  }
  return ordered;
}

function parseSinceArg() {
  const rawArg = process.argv.find((arg) => arg.startsWith("--since="));
  if (!rawArg) return null;

  const value = rawArg.slice("--since=".length).trim();
  if (!value) {
    console.error("Invalid --since value. Example: --since=2026-12-24");
    process.exit(1);
  }

  // Date-only (YYYY-MM-DD) -> start of that day in IST (+05:30)
  const isoInput = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? `${value}T00:00:00+05:30`
    : value;

  const parsed = new Date(isoInput);
  if (Number.isNaN(parsed.getTime())) {
    console.error(
      `Invalid --since date "${value}". Use YYYY-MM-DD (e.g. --since=2026-12-24).`,
    );
    process.exit(1);
  }

  return {
    raw: value,
    iso: parsed.toISOString(),
    display: formatDate(parsed.toISOString()),
  };
}

async function main() {
  loadEnvLocal();
  const sinceFilter = parseSinceArg();

  const {
    SANITY_PROJECT_ID,
    SANITY_DATASET,
    SANITY_API_VERSION,
    SANITY_WRITE_TOKEN,
  } = process.env;

  if (!SANITY_PROJECT_ID || !SANITY_DATASET) {
    console.error(
      "Missing SANITY_PROJECT_ID or SANITY_DATASET in .env.local.",
    );
    process.exit(1);
  }

  const client = createClient({
    projectId: SANITY_PROJECT_ID,
    dataset: SANITY_DATASET,
    apiVersion: SANITY_API_VERSION || "2023-01-01",
    token: SANITY_WRITE_TOKEN,
    useCdn: false,
  });

  const filterClause = sinceFilter
    ? `_type == "application" && _createdAt >= $since`
    : `_type == "application"`;

  const query = `*[${filterClause}] | order(_createdAt asc) {
    _id,
    _createdAt,
    name,
    email,
    status,
    "department": coalesce(position->position, position->name, "Unknown"),
    answers[] {
      question,
      textAnswer,
      "imageUrl": imageAnswer.asset->url
    }
  }`;

  const params = sinceFilter ? { since: sinceFilter.iso } : {};

  if (sinceFilter) {
    console.log(
      `Fetching applications from Sanity since ${sinceFilter.display} (IST)...`,
    );
  } else {
    console.log("Fetching ALL applications from Sanity...");
  }

  const applications = await client.fetch(query, params);

  if (!applications || applications.length === 0) {
    console.log(
      sinceFilter
        ? `No applications found since ${sinceFilter.display} (IST).`
        : "No applications found in Sanity.",
    );
    return;
  }

  const outputDir = path.join(process.cwd(), "exports");
  fs.mkdirSync(outputDir, { recursive: true });

  // Clear old auto-generated CSVs so build-xlsx.py never mixes old departments into the new sheet
  for (const file of fs.readdirSync(outputDir)) {
    if (file.toLowerCase().endsWith(".csv")) {
      fs.unlinkSync(path.join(outputDir, file));
    }
  }

  // 1. Export ALL applications into one master CSV
  const allQuestions = collectQuestionColumns(applications);
  const allCsvPath = path.join(outputDir, "ALL_applications.csv");
  fs.writeFileSync(allCsvPath, buildCsv(applications, allQuestions), "utf8");
  console.log(
    `Saved ${applications.length} row(s) -> ${path.relative(process.cwd(), allCsvPath)}`,
  );

  // 2. Group by department/position and export one CSV per department
  const byDepartment = new Map();
  for (const app of applications) {
    const dept = (app.department || "Unknown").trim();
    if (!byDepartment.has(dept)) byDepartment.set(dept, []);
    byDepartment.get(dept).push(app);
  }

  for (const [dept, rows] of byDepartment.entries()) {
    const deptQuestions = collectQuestionColumns(rows);
    const deptFile = `${sanitizeFilename(dept)}.csv`;
    const deptPath = path.join(outputDir, deptFile);
    fs.writeFileSync(deptPath, buildCsv(rows, deptQuestions), "utf8");
    console.log(
      `Saved ${rows.length} row(s) -> ${path.relative(process.cwd(), deptPath)}`,
    );
  }

  // 3. Also build a multi-tab Excel workbook (.xlsx) via Python + openpyxl
  const xlsxScript = path.join(__dirname, "build-xlsx.py");
  if (fs.existsSync(xlsxScript)) {
    try {
      execFileSync("python", [xlsxScript], { stdio: "inherit" });
    } catch (err) {
      console.warn(
        "\nCould not auto-build .xlsx (make sure Python + openpyxl are installed). CSV files are ready!",
      );
    }
  }

  console.log("\nDone! Open exports/Junoon_Applications.xlsx or the CSV files in Excel.");
}

main().catch((err) => {
  console.error("Export failed:", err.message || err);
  process.exit(1);
});
