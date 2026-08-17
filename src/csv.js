const HEADER_ALIASES = {
  id: ["참가자ID", "참가자아이디", "ID", "participantid"],
  name: ["이름", "성명", "name", "participant"],
  gender: ["성별", "남녀", "gender", "sex"],
  region: ["노회", "지역", "소속노회", "presbytery", "region"],
  days: ["참석일", "참석날짜", "참석요일", "날짜", "요일", "days", "availability"],
  isLeader: ["조장", "리더", "조장여부", "leader", "isleader"],
  fixedGroup: ["고정조", "현재조", "배정조", "조", "fixedgroup", "group"],
  note: ["비고", "메모", "note", "notes"],
};

const DAY_ORDER = ["월", "화", "수", "목", "금", "토", "일"];

function compact(value) {
  return String(value ?? "").trim().toLowerCase().replace(/[\s_.-]+/g, "");
}

function detectDelimiter(text) {
  const firstLine = String(text).split(/\r?\n/, 1)[0] || "";
  const candidates = ["\t", ",", ";"];
  return candidates
    .map((delimiter) => ({ delimiter, count: firstLine.split(delimiter).length - 1 }))
    .sort((a, b) => b.count - a.count)[0].delimiter;
}

export function parseDelimited(text, delimiter = detectDelimiter(text)) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const input = String(text ?? "").replace(/^\uFEFF/, "");

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell.replace(/\r$/, ""));
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  row.push(cell.replace(/\r$/, ""));
  if (row.some((value) => value.trim() !== "")) rows.push(row);
  return rows;
}

export function normalizeGender(value) {
  const key = compact(value);
  if (["남", "남자", "남성", "m", "male"].includes(key)) return "남";
  if (["여", "여자", "여성", "f", "female"].includes(key)) return "여";
  return "";
}

export function normalizeBoolean(value) {
  const key = compact(value);
  return ["예", "네", "y", "yes", "true", "1", "조장", "리더", "o", "○"].includes(key);
}

export function normalizeDays(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return [];
  const normalized = raw
    .replace(/([월화수목금토일])요일/g, "$1")
    .replace(/요일/g, " ");
  const found = new Set();

  const rangePattern = /([월화수목금토일])\s*(?:~|-|–|—|부터)\s*([월화수목금토일])/g;
  let match;
  while ((match = rangePattern.exec(normalized))) {
    const start = DAY_ORDER.indexOf(match[1]);
    const end = DAY_ORDER.indexOf(match[2]);
    if (start >= 0 && end >= start) {
      DAY_ORDER.slice(start, end + 1).forEach((day) => found.add(day));
    }
  }

  const withoutRanges = normalized.replace(rangePattern, " ");
  for (const char of withoutRanges) {
    if (DAY_ORDER.includes(char)) found.add(char);
  }

  if (found.size) return DAY_ORDER.filter((day) => found.has(day));
  return [...new Set(normalized.split(/[,/·|\s]+/).map((day) => day.trim()).filter(Boolean))];
}

export function parsePeople(text) {
  const rows = parseDelimited(text);
  if (!rows.length) return { people: [], warnings: ["읽을 수 있는 행이 없습니다."] };
  const headers = rows[0].map(compact);
  const columnMap = {};

  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const aliasKeys = aliases.map(compact);
    columnMap[field] = headers.findIndex((header) => aliasKeys.includes(header));
  }

  if (columnMap.name < 0) {
    return {
      people: [],
      warnings: ["첫 행에서 ‘이름’ 헤더를 찾지 못했습니다. 헤더를 포함해 다시 붙여넣어 주세요."],
    };
  }

  const warnings = [];
  for (const required of ["gender", "region", "days"]) {
    if (columnMap[required] < 0) warnings.push(`${HEADER_ALIASES[required][0]} 열이 없어 빈 값으로 가져왔습니다.`);
  }

  const people = rows.slice(1).flatMap((row, index) => {
    const name = String(row[columnMap.name] ?? "").trim();
    if (!name) return [];
    const sourceId = columnMap.id >= 0 ? String(row[columnMap.id] ?? "").trim() : "";
    const fixedRaw = columnMap.fixedGroup >= 0 ? String(row[columnMap.fixedGroup] ?? "").trim() : "";
    const fixedMatch = fixedRaw.match(/^(\d+)\s*(?:조)?$/u);
    const fixedGroup = fixedMatch && Number(fixedMatch[1]) > 0 ? Number(fixedMatch[1]) : null;
    if (fixedRaw && fixedGroup == null) {
      warnings.push(`${index + 2}행 고정조 ‘${fixedRaw}’는 1 이상의 정수 형식이 아니어서 비워 두었습니다.`);
    }
    return [{
      id: sourceId || makeId(index),
      name,
      gender: columnMap.gender >= 0 ? normalizeGender(row[columnMap.gender]) : "",
      region: columnMap.region >= 0 ? String(row[columnMap.region] ?? "").trim() : "",
      days: columnMap.days >= 0 ? normalizeDays(row[columnMap.days]) : [],
      isLeader: columnMap.isLeader >= 0 ? normalizeBoolean(row[columnMap.isLeader]) : false,
      fixedGroup,
      note: columnMap.note >= 0 ? String(row[columnMap.note] ?? "").trim() : "",
    }];
  });

  return { people, warnings };
}

export function makeId(salt = "") {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `p-${Date.now().toString(36)}-${String(salt)}-${Math.random().toString(36).slice(2, 9)}`;
}

export function toCsv(rows) {
  return rows.map((row) => row.map((value) => {
    let text = String(value ?? "");
    if (typeof value === "string" && /^\s*[=+\-@]/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }).join(",")).join("\r\n");
}

export function downloadCsv(filename, rows) {
  const blob = new Blob(["\uFEFF", toCsv(rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function emptyPerson() {
  return {
    id: makeId(),
    name: "",
    gender: "",
    region: "",
    days: [],
    isLeader: false,
    fixedGroup: null,
    note: "",
  };
}
