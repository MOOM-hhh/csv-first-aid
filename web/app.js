"use strict";

function runCsvWorker(createReader, createWriter) {
  const csv = createReader();
  const writeWorkbook = createWriter();
  let source;

  self.onmessage = async ({ data }) => {
    try {
      if (data.action === "inspect") {
        if (data.file.size > csv.inputLimit) throw new csv.CsvError("tooLarge");
        const { text, encoding } = csv.decode(await data.file.arrayBuffer(), data.encoding);
        const separator = data.separator === "auto" ? csv.guessSeparator(text) : data.separator;
        const report = csv.inspect(text, separator);
        source = { text, separator, hasHeader: report.hasHeader };
        self.postMessage({ type: "report", report, encoding, separator, pageSize: csv.issuePageSize });
      } else if (data.action === "issue-page" && source) {
        const issues = csv.issuePage(source.text, source.separator, data.filter, data.offset);
        self.postMessage({ type: "issue-page", request: data.request, issues });
      } else if (data.action === "issue-report" && source) {
        const blob = csv.issueReport(source.text, source.separator, data.filter, data.labels);
        self.postMessage({ type: "download", action: data.action, blob });
      } else if (data.action === "export" && source?.hasHeader) {
        const blob = writeWorkbook(csv.records(source.text, source.separator));
        self.postMessage({ type: "download", action: data.action, blob });
      }
    } catch (error) {
      const fallbacks = { inspect: "readError", export: "exportError", "issue-report": "issueReportError" };
      const code = typeof error?.code === "string" ? error.code : fallbacks[data.action];
      self.postMessage({ type: "error", action: data.action, request: data.request, code, details: error?.details });
    }
  };
}

(() => {
  const byId = (id) => document.getElementById(id);
  const encodingSelect = byId("encoding");
  const separatorSelect = byId("separator");
  const resultSection = byId("results");
  const exportButton = byId("export");
  const issueFilter = byId("issue-filter");
  const issueDownload = byId("download-issues");
  const fileInput = byId("file-input");
  const dropZone = byId("drop-zone");
  const selectedName = byId("file-name");
  const languageButton = byId("language");
  const staticLabels = document.querySelectorAll("[data-label]");
  const separatorKeys = { ",": "comma", ";": "semicolon", "\t": "tab", "|": "pipe" };
  const encodingNames = new Map(Array.from(encodingSelect.options, (option) => [option.value, option.textContent]));
  const sample = [
    "Order ID;City;Tracking code;Note",
    '000128;深圳;836123456789012345;"Arrived; checked"',
    '000129;;836123456789012346;"Address on two lines\r\nUnit 8"',
    "000130;München;836123456789012347",
  ].join("\r\n");

  let language = navigator.language.startsWith("zh") ? "zh-CN" : "en";
  let file;
  let workerUrl;
  let worker;
  let currentReport;
  let issueView;
  let issueRequest = 0;
  let exportAction;
  const messages = {};

  function t(key, values) {
    const label = browserMessages[language][key];
    return typeof label === "function" ? label(values) : label;
  }

  function renderMessage(id) {
    const { key, details, style } = messages[id] ?? {};
    const element = byId(id);
    element.className = style ? `status ${style}` : "status";

    if (!key) element.textContent = "";
    else if (key === "ambiguousSeparator") {
      const choices = details.choices.map((separator) => t(separatorKeys[separator])).join(language === "en" ? ", " : "、");
      element.textContent = t(key, { choices });
    } else if (key === "encodingError") {
      element.textContent = details.encoding === "auto" ? t("autoEncodingError")
        : t(key, { encoding: encodingNames.get(details.encoding) });
    } else element.textContent = t(key, details);
  }

  function setMessage(id, key, details, style) {
    messages[id] = { key, details, style };
    renderMessage(id);
  }

  function renderPreview(report, number) {
    const preview = byId("preview");
    const table = byId("preview-table");
    preview.hidden = !report.preview.length;
    table.replaceChildren();
    if (preview.hidden) return;

    const width = report.preview.reduce((max, row) => Math.max(max, row.cells.length), 0);
    const hints = [];
    if (report.rows + 1 > report.preview.length || report.widest > width) {
      hints.push(t("previewLimit", { rows: report.preview.length, columns: width }));
    }
    if (report.croppedValues) hints.push(t("previewText"));
    byId("preview-hint").textContent = hints.join(" ");

    const head = table.createTHead().insertRow();
    const sourceHeading = document.createElement("th");
    sourceHeading.scope = "col";
    sourceHeading.textContent = t("sourceLine");
    head.append(sourceHeading);
    const [header, ...rows] = report.preview;
    for (let index = 0; index < width; index += 1) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = header.cells[index] ?? "—";
      head.append(cell);
    }

    const body = table.createTBody();
    for (const row of rows) {
      const previewRow = body.insertRow();
      const line = document.createElement("th");
      line.scope = "row";
      line.textContent = number.format(row.line);
      previewRow.append(line);
      for (let index = 0; index < width; index += 1) {
        const cell = previewRow.insertCell();
        const value = row.cells[index];
        cell.textContent = value ?? "—";
        cell.classList.toggle("missing", value === undefined);
      }
    }
  }

  function updateDownloadControls() {
    const report = currentReport?.report;
    exportButton.disabled = !worker || !report?.hasHeader || Boolean(exportAction);
    issueDownload.disabled = !worker || !report?.issueCount || Boolean(exportAction) || issueView.loading;
  }

  function renderIssueRecord(record) {
    const block = document.createElement("div");
    block.className = "issue-record";
    if (record.cells.length) {
      const fields = document.createElement("dl");
      record.cells.forEach((value, index) => {
        const title = document.createElement("dt");
        title.textContent = t("recordColumn", { column: record.columns[index] });
        const cell = document.createElement("dd");
        cell.textContent = value.trim() ? value : t("emptyCell");
        fields.append(title, cell);
      });
      block.append(fields);
    }

    const hints = [];
    if (!record.cells.length) hints.push(t("emptyRecord"));
    if (record.totalColumns > record.cells.length) {
      hints.push(t("recordWidth", { shown: record.cells.length, total: record.totalColumns }));
    }
    if (record.croppedValues) hints.push(t("previewText"));
    if (hints.length) {
      const note = document.createElement("p");
      note.className = "muted";
      note.textContent = hints.join(" ");
      block.append(note);
    }
    return block;
  }

  function filteredCount() {
    const report = currentReport.report;
    return issueView.filter === "all" ? report.issueCount : report.issueCounts[issueView.filter];
  }

  function renderIssues(number = new Intl.NumberFormat(language)) {
    const { report, pageSize } = currentReport;
    const { issues, offset, loading, error } = issueView;
    issueDownload.textContent = t(issueView.filter === "all" ? "downloadIssues" : "downloadFilteredIssues");
    const list = byId("issue-list");
    list.replaceChildren();
    list.hidden = !issues.length;
    for (const issue of issues) {
      const item = document.createElement("li");
      const line = document.createElement("strong");
      line.textContent = t("line", { line: number.format(issue.line) });
      const description = document.createTextNode(t(issue.code, issue));
      if (issue.record) {
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.append(line, description);
        details.append(summary, renderIssueRecord(issue.record));
        item.append(details);
      } else item.append(line, description);
      list.append(item);
    }

    const total = filteredCount();
    byId("issue-pages").hidden = total <= pageSize;
    byId("issue-prev").disabled = !worker || loading || offset === 0;
    byId("issue-next").disabled = !worker || loading || offset + pageSize >= total;
    let summary = "";
    if (loading) summary = t("issueLoading");
    else if (error) summary = t("issuePageError");
    else if (!report.issueCount) summary = t("noIssues");
    else if (total > pageSize) summary = t("issueRange", {
      first: number.format(offset + 1), last: number.format(offset + issues.length), total: number.format(total),
    });
    byId("issue-summary").textContent = summary;
    updateDownloadControls();
  }

  function renderReport() {
    const { report, encoding, separator } = currentReport;
    const number = new Intl.NumberFormat(language);
    byId("format").textContent = t("format", {
      encoding: encodingNames.get(encoding), separator: t(separatorKeys[separator]),
    });
    byId("rows").textContent = number.format(report.rows);
    byId("columns").textContent = number.format(report.columns);
    byId("issue-count").textContent = number.format(report.issueCount);
    byId("issue-count").classList.toggle("has-issues", report.issueCount > 0);
    byId("export-hint").hidden = !report.hasHeader;
    renderPreview(report, number);

    byId("issue-tools").hidden = !report.issueCount;
    const names = browserMessages[language].issueNames;
    const options = [["all", report.issueCount], ...Object.entries(report.issueCounts)];
    issueFilter.replaceChildren(...options.map(([code, count]) => (
      new Option(names[code] + " (" + number.format(count) + ")", code)
    )));
    issueFilter.value = issueView.filter;
    renderIssues(number);
  }

  function localize() {
    document.documentElement.lang = language;
    languageButton.textContent = language === "en" ? "简体中文" : "English";
    languageButton.lang = language === "en" ? "zh-CN" : "en";
    for (const element of staticLabels) element.textContent = t(element.dataset.label);
    if (currentReport) renderReport();
    renderMessage("status");
    renderMessage("export-status");
    renderMessage("issue-export-status");
  }

  function download(blob, suffix) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const name = file.name.replace(/\.[^.]+$/, "").trim() || "data";
    link.href = url;
    link.download = name + suffix;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function finishExport(message) {
    const issueReport = message.action === "issue-report";
    const status = issueReport ? "issue-export-status" : "export-status";
    exportAction = undefined;
    updateDownloadControls();
    if (message.type === "download") {
      download(message.blob, issueReport ? "-issues.csv" : ".xlsx");
      setMessage(status, issueReport ? "issueExported" : "exported");
    } else {
      setMessage(status, message.code, message.details, "error");
    }
  }

  function showIssuePage(filter, offset) {
    if (!worker) return;
    issueView = { filter, offset, issues: [], loading: true };
    renderIssues();
    worker.postMessage({ action: "issue-page", filter, offset, request: ++issueRequest });
  }

  function inspect() {
    if (!file) return;
    worker?.terminate();
    worker = undefined;
    currentReport = undefined;
    issueView = undefined;
    exportAction = undefined;
    resultSection.hidden = true;
    setMessage("export-status");
    setMessage("issue-export-status");
    setMessage("status", "checking");

    try {
      if (!workerUrl) {
        // A Blob worker lets the tool run from a local file without a web server.
        const script = `(${runCsvWorker})(${createCsvReader}, ${createWorkbookWriter});`;
        workerUrl = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
      }
      const active = new Worker(workerUrl);
      worker = active;
      active.addEventListener("message", ({ data }) => {
        if (active !== worker) return;
        if (data.type === "report") {
          currentReport = data;
          issueView = { filter: "all", offset: 0, issues: data.report.issues, loading: false };
          renderReport();
          resultSection.hidden = false;
          setMessage("status", "checked", { rows: data.report.rows, issues: data.report.issueCount }, "visually-hidden");
        } else if (data.action === "export" || data.action === "issue-report") finishExport(data);
        else if (data.type === "issue-page" || data.action === "issue-page") {
          if (data.request !== issueRequest) return;
          issueView.issues = data.issues ?? [];
          issueView.loading = false;
          issueView.error = data.type === "error";
          renderIssues();
        }
        else setMessage("status", data.code, data.details, "error");
      });
      active.addEventListener("error", () => {
        if (active !== worker) return;
        worker.terminate();
        worker = undefined;
        if (exportAction) {
          const reportExport = exportAction === "issue-report";
          const status = reportExport ? "issue-export-status" : "export-status";
          setMessage(status, "exportWorkerError", {}, "error");
          exportAction = undefined;
        } else if (!issueView?.loading) setMessage("status", "readError", {}, "error");
        if (currentReport) {
          issueView.error = issueView.loading;
          issueView.loading = false;
          renderIssues();
        }
      });
      active.postMessage({
        action: "inspect", file, encoding: encodingSelect.value,
        separator: separatorSelect.value === "tab" ? "\t" : separatorSelect.value,
      });
    } catch {
      setMessage("status", "readError", {}, "error");
    }
  }

  function openFile(nextFile) {
    if (!nextFile) return;
    file = nextFile;
    selectedName.textContent = file.name;
    selectedName.hidden = false;
    inspect();
  }

  byId("choose").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    openFile(fileInput.files[0]);
    fileInput.value = "";
  });
  byId("sample").addEventListener("click", () => {
    encodingSelect.value = "auto";
    separatorSelect.value = "auto";
    openFile(new File([sample], "example-orders.csv", { type: "text/csv" }));
  });
  encodingSelect.addEventListener("change", inspect);
  separatorSelect.addEventListener("change", inspect);

  dropZone.addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    dropZone.classList.add("active");
  });
  dropZone.addEventListener("dragleave", (event) => {
    if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove("active");
  });
  dropZone.addEventListener("drop", (event) => {
    const files = event.dataTransfer.files;
    if (files.length > 1) setMessage("status", "oneFile", {}, "error");
    else openFile(files[0]);
  });
  for (const eventName of ["dragover", "drop"]) {
    window.addEventListener(eventName, (event) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
      if (event.type === "drop") dropZone.classList.remove("active");
    });
  }

  exportButton.addEventListener("click", () => {
    if (!worker || !currentReport?.report.hasHeader || exportAction) return;
    exportAction = "export";
    updateDownloadControls();
    setMessage("export-status", "exporting");
    worker.postMessage({ action: "export" });
  });
  issueFilter.addEventListener("change", () => showIssuePage(issueFilter.value, 0));
  byId("issue-prev").addEventListener("click", () => showIssuePage(issueView.filter, issueView.offset - currentReport.pageSize));
  byId("issue-next").addEventListener("click", () => showIssuePage(issueView.filter, issueView.offset + currentReport.pageSize));
  issueDownload.addEventListener("click", () => {
    if (!worker || !currentReport?.report.issueCount || exportAction || issueView.loading) return;
    exportAction = "issue-report";
    updateDownloadControls();
    setMessage("issue-export-status", "issueExporting");
    const headings = ["sourceLine", "issueType", "affectedColumns", "expectedColumns", "actualColumns"].map((key) => t(key));
    worker.postMessage({
      action: "issue-report", filter: issueView.filter, labels: { headings, names: browserMessages[language].issueNames },
    });
  });
  languageButton.addEventListener("click", () => {
    language = language === "en" ? "zh-CN" : "en";
    localize();
  });
  localize();
})();
