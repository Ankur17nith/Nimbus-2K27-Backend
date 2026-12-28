const IST_OFFSET_MS = 5.5 * 60 * 60_000; // India has one time zone and no summer time.

/**
 * Formats a Date in IST (Asia/Kolkata) as "YYYY-MM-DD HH:mm:ss IST".
 * @param {Date} date
 * @returns {string}
 */
export function formatIstTimestamp(date) {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS).toISOString();
  return `${shifted.slice(0, 10)} ${shifted.slice(11, 19)} IST`;
}

/**
 * Quotes a CSV cell safely and neutralizes spreadsheet formulas starting with =, +, -, or @.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeCsvCell(value) {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

const ATTENDANCE_CSV_HEADERS = [
  "name",
  "email",
  "roll_number",
  "department",
  "year_of_study",
  "marked_at",
  "points",
  "rating",
  "feedback_options",
  "comment",
];

export const ATTENDANCE_CSV_HEADER_LINE = `${ATTENDANCE_CSV_HEADERS.join(",")}\r\n`;

/**
 * Serializes attendance rows joined with optional feedback into CSV lines, without the header.
 * @param {Array<{
 *   name: string | null,
 *   email: string | null,
 *   rollNumber: string | null,
 *   department: string | null,
 *   yearOfStudy: number | null,
 *   markedAt: Date,
 *   points: number,
 *   rating?: number | null,
 *   feedbackOptions?: string[] | null,
 *   comment?: string | null,
 * }>} rows
 * @returns {string}
 */
export function buildAttendanceCsvLines(rows) {
  const lines = [];
  for (const row of rows) {
    const options = Array.isArray(row.feedbackOptions)
      ? row.feedbackOptions.join(";")
      : "";
    lines.push(
      [
        row.name,
        row.email,
        row.rollNumber,
        row.department,
        row.yearOfStudy,
        formatIstTimestamp(row.markedAt),
        row.points,
        row.rating ?? "",
        options,
        row.comment ?? "",
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }
  return lines.map((line) => `${line}\r\n`).join("");
}
