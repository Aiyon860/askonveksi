const APP_TIME_ZONE = "Asia/Jakarta";

function formatDownloadDate(date: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: APP_TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(date);
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";

  return `${day}-${month}-${year}`;
}

function filenameSlug(value: string, preserveCase = false) {
  const cased = preserveCase ? value : value.toLowerCase();
  return cased
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(preserveCase ? /[^a-z0-9]+/gi : /[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "export";
}

export function downloadFilename(subject: string, extension: string, date = new Date(), preserveCase = false) {
  const safeExtension = extension.replace(/^\.+/, "").replace(/[^a-z0-9]+/gi, "").toLowerCase() || "bin";
  return `${filenameSlug(subject, preserveCase)}-${formatDownloadDate(date)}.${safeExtension}`;
}
