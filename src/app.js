import allocateGroups from "./allocator.js";
import {
  downloadCsv,
  emptyPerson,
  makeId,
  normalizeDays,
  parsePeople,
} from "./csv.js";

const STORAGE_KEY = "balanced-group-maker-v1";
const DAY_ORDER = ["월", "화", "수", "목", "금", "토", "일"];

const elements = Object.fromEntries([
  "group-count", "balance-days", "seed", "headcount-weight", "gender-weight", "region-weight",
  "people-count", "people-body", "empty-state", "notice-area", "search-people", "paste-panel",
  "paste-input", "append-import", "file-input", "run-allocation", "ready-title", "ready-description",
  "results", "result-caption", "quality-cards", "result-warnings", "view-cards", "view-daily",
  "view-regions", "region-options",
].map((id) => [id, document.getElementById(id)]));

const state = {
  people: [],
  result: null,
  importWarnings: [],
  rerunCount: 0,
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function normalizePerson(person, index = 0) {
  return {
    id: String(person?.id || makeId(index)),
    name: String(person?.name ?? "").trim(),
    gender: ["남", "여"].includes(person?.gender) ? person.gender : "",
    region: String(person?.region ?? "").trim(),
    days: Array.isArray(person?.days) ? [...new Set(person.days.map(String))] : normalizeDays(person?.days),
    isLeader: Boolean(person?.isLeader),
    fixedGroup: Number.isInteger(Number(person?.fixedGroup)) && Number(person.fixedGroup) > 0
      ? Number(person.fixedGroup)
      : null,
    note: String(person?.note ?? "").trim(),
  };
}

function getSettings() {
  const groupCount = Math.max(2, Math.min(30, Math.round(Number(elements["group-count"].value) || 10)));
  return {
    groupCount,
    balanceDays: normalizeDays(elements["balance-days"].value),
    seed: elements.seed.value.trim() || "2026",
    weights: {
      headcount: Number(elements["headcount-weight"].value),
      gender: Number(elements["gender-weight"].value),
      region: Number(elements["region-weight"].value),
    },
  };
}

function saveState() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ people: state.people, settings: getSettings() }));
  } catch {
    // 사생활 보호 모드처럼 sessionStorage가 막힌 환경에서도 앱 계산은 계속된다.
  }
}

function restoreState() {
  try {
    // 초기 개발판에서 남았을 수 있는 영구 저장 명단을 지운다.
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* 영구 저장소가 차단된 환경 */ }
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "null");
    if (!saved) return;
    state.people = Array.isArray(saved.people) ? saved.people.map(normalizePerson) : [];
    const settings = saved.settings || {};
    if (settings.groupCount) elements["group-count"].value = settings.groupCount;
    if (Array.isArray(settings.balanceDays) && settings.balanceDays.length) {
      elements["balance-days"].value = settings.balanceDays.join(", ");
    }
    if (settings.seed != null) elements.seed.value = settings.seed;
    for (const key of ["headcount", "gender", "region"]) {
      const input = elements[`${key}-weight`];
      if (settings.weights?.[key] != null) input.value = settings.weights[key];
    }
  } catch {
    try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* 저장소가 차단된 환경 */ }
  }
}

function setImportWarnings(warnings = []) {
  state.importWarnings = warnings.filter(Boolean);
}

function invalidateResult() {
  state.result = null;
  elements.results.hidden = true;
}

function peopleWithNames() {
  return state.people.filter((person) => person.name.trim());
}

function renderPeople() {
  const query = elements["search-people"].value.trim().toLocaleLowerCase("ko");
  const groupCount = getSettings().groupCount;
  const rows = state.people.map((person, index) => {
    const searchable = `${person.name} ${person.region} ${person.note}`.toLocaleLowerCase("ko");
    const hidden = query && !searchable.includes(query);
    const groupOptions = Array.from({ length: groupCount }, (_, groupIndex) => {
      const value = groupIndex + 1;
      return `<option value="${value}" ${person.fixedGroup === value ? "selected" : ""}>${value}조</option>`;
    }).join("");
    return `
      <tr data-id="${escapeHtml(person.id)}" class="${hidden ? "row-hidden" : ""}">
        <td><input class="cell-input ${person.name ? "" : "missing-field"}" data-field="name" value="${escapeHtml(person.name)}" placeholder="이름" aria-label="${index + 1}행 이름" /></td>
        <td>
          <select class="cell-select ${person.gender ? "" : "missing-field"}" data-field="gender" aria-label="${index + 1}행 성별">
            <option value="">선택</option>
            <option value="남" ${person.gender === "남" ? "selected" : ""}>남</option>
            <option value="여" ${person.gender === "여" ? "selected" : ""}>여</option>
          </select>
        </td>
        <td><input class="cell-input ${person.region ? "" : "missing-field"}" data-field="region" value="${escapeHtml(person.region)}" list="region-options" placeholder="노회" aria-label="${index + 1}행 노회" /></td>
        <td><input class="cell-input ${person.days.length ? "" : "missing-field"}" data-field="days" value="${escapeHtml(person.days.join(","))}" placeholder="수,목,금" aria-label="${index + 1}행 참석일" /></td>
        <td class="center"><input class="leader-check" data-field="isLeader" type="checkbox" ${person.isLeader ? "checked" : ""} aria-label="${index + 1}행 조장" /></td>
        <td>
          <select class="cell-select" data-field="fixedGroup" aria-label="${index + 1}행 고정조">
            <option value="">없음</option>${groupOptions}
          </select>
        </td>
        <td><input class="cell-input" data-field="note" value="${escapeHtml(person.note)}" placeholder="선택 사항" aria-label="${index + 1}행 비고" /></td>
        <td><button class="delete-row" data-delete-person type="button" title="참가자 삭제" aria-label="${escapeHtml(person.name || `${index + 1}행`)} 삭제">×</button></td>
      </tr>`;
  }).join("");

  elements["people-body"].innerHTML = rows;
  elements["empty-state"].hidden = state.people.length > 0;
  elements["people-count"].textContent = String(peopleWithNames().length);
  updateRegionOptions();
  updateReadiness();
}

function updateRegionOptions() {
  const regions = [...new Set(state.people.map((person) => person.region.trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "ko"));
  elements["region-options"].innerHTML = regions.map((region) => `<option value="${escapeHtml(region)}"></option>`).join("");
}

function validateRoster() {
  const { groupCount, balanceDays } = getSettings();
  const rawGroupCount = Number(elements["group-count"].value);
  const people = peopleWithNames();
  const errors = [];
  const warnings = [...state.importWarnings];

  if (!people.length) errors.push("참가자를 한 명 이상 입력해주세요.");
  if (!Number.isInteger(rawGroupCount) || rawGroupCount < 2 || rawGroupCount > 30) {
    errors.push("조 개수는 2~30 사이의 정수로 입력해주세요.");
  }
  if (!balanceDays.length) errors.push("균형을 계산할 날짜를 한 개 이상 입력해주세요.");
  if (people.length && people.length < groupCount) errors.push(`참가자 ${people.length}명보다 조 ${groupCount}개가 더 많습니다.`);

  const missingGender = people.filter((person) => !person.gender);
  const missingRegion = people.filter((person) => !person.region);
  const missingDays = people.filter((person) => !person.days.some((day) => balanceDays.includes(day)));
  if (missingGender.length) errors.push(`성별 미입력 ${missingGender.length}명: ${missingGender.slice(0, 4).map((p) => p.name).join(", ")}${missingGender.length > 4 ? " 외" : ""}`);
  if (missingRegion.length) errors.push(`노회 미입력 ${missingRegion.length}명: ${missingRegion.slice(0, 4).map((p) => p.name).join(", ")}${missingRegion.length > 4 ? " 외" : ""}`);
  if (missingDays.length && balanceDays.length) errors.push(`계산 날짜에 참석일이 없는 참가자 ${missingDays.length}명을 확인해주세요.`);

  const invalidFixed = people.filter((person) => person.fixedGroup && person.fixedGroup > groupCount);
  if (invalidFixed.length) errors.push(`고정조가 ${groupCount}조 범위를 벗어난 참가자가 ${invalidFixed.length}명 있습니다.`);

  const duplicateNames = [...new Set(people.map((person) => person.name).filter((name, index, all) => all.indexOf(name) !== index))];
  if (duplicateNames.length) warnings.push(`동명이인 가능성: ${duplicateNames.join(", ")} — 비고로 서로 구분해 주세요.`);
  const duplicateIds = [...new Set(people.map((person) => person.id).filter((id, index, all) => all.indexOf(id) !== index))];
  if (duplicateIds.length) errors.push(`중복 참가자ID가 있습니다: ${duplicateIds.slice(0, 4).join(", ")}${duplicateIds.length > 4 ? " 외" : ""}`);

  const leaderCount = people.filter((person) => person.isLeader).length;
  if (people.length && leaderCount !== groupCount) {
    warnings.push(`조는 ${groupCount}개이고 조장은 ${leaderCount}명입니다. 조장 수가 정확히 맞지 않아 일부 조에 0명 또는 2명 이상 배치될 수 있습니다.`);
  }

  if (people.length) {
    for (const day of balanceDays) {
      const attendees = people.filter((person) => person.days.includes(day));
      if (attendees.length < groupCount) warnings.push(`${day}요일 참석자는 ${attendees.length}명이라 모든 조에 1명 이상 배치할 수 없습니다.`);
    }
  }

  return { errors, warnings };
}

function updateReadiness() {
  const { errors, warnings } = validateRoster();
  elements["run-allocation"].disabled = errors.length > 0;
  if (!peopleWithNames().length) {
    elements["ready-title"].textContent = "명단을 입력해주세요";
    elements["ready-description"].textContent = "필수 정보가 준비되면 자동 편성을 시작할 수 있습니다.";
  } else if (errors.length) {
    elements["ready-title"].textContent = `${errors.length}가지 항목을 확인해주세요`;
    elements["ready-description"].textContent = errors[0];
  } else {
    elements["ready-title"].textContent = `${peopleWithNames().length}명, 편성 준비 완료`;
    elements["ready-description"].textContent = warnings.length ? `${warnings.length}개의 참고 경고가 있습니다.` : "모든 필수 정보가 입력되었습니다.";
  }

  const notices = [...errors.map((text) => ({ type: "error", text })), ...warnings.map((text) => ({ type: "warning", text }))];
  elements["notice-area"].innerHTML = notices.slice(0, 7).map(({ type, text }) => `
    <div class="notice ${type}"><b>${type === "error" ? "확인" : "참고"}</b><span>${escapeHtml(text)}</span></div>
  `).join("");
}

function applyImportedPeople(people, warnings, append = false) {
  const normalized = people.map(normalizePerson);
  state.people = append ? [...state.people, ...normalized] : normalized;
  setImportWarnings(warnings);
  state.result = null;
  elements.results.hidden = true;
  renderPeople();
  saveState();
  if (state.people.length) {
    elements["notice-area"].insertAdjacentHTML("afterbegin", `<div class="notice success"><b>완료</b><span>${state.people.length}명의 명단을 불러왔습니다.</span></div>`);
  }
}

function demoPeople() {
  const regions = ["서울", "부산", "영남", "동부", "서울", "영남"];
  const patterns = [
    ["수", "목", "금"], ["수", "목", "금"], ["목", "금"], ["수", "목"], ["금"],
  ];
  return Array.from({ length: 40 }, (_, index) => ({
    id: makeId(index),
    name: `참가자${String(index + 1).padStart(2, "0")}`,
    gender: index % 2 === 0 ? "남" : "여",
    region: regions[index % regions.length],
    days: patterns[index % patterns.length],
    isLeader: index < 10,
    fixedGroup: null,
    note: index < 10 ? "예시 조장" : "",
  }));
}

function groupMembers(group) {
  if (Array.isArray(group)) return group;
  return Array.isArray(group?.members) ? group.members : [];
}

function normalizeResultGroups(result, originals) {
  const originalById = new Map(originals.map((person) => [person.id, person]));
  const groups = Array.isArray(result?.groups) ? result.groups : [];
  return groups.map((group, index) => ({
    index: Number(group?.id ?? group?.number ?? (Number(group?.index ?? index) + 1)),
    members: groupMembers(group).map((member) => originalById.get(member.id) || member),
  }));
}

function analyzeGroups(groups, days) {
  const regions = [...new Set(groups.flatMap((group) => group.members.map((person) => person.region)).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "ko"));
  const dayStats = {};
  let maxDayGap = 0;
  let maxGenderDeviation = 0;
  let maxRegionGap = 0;

  for (const day of days) {
    const stats = groups.map((group) => {
      const attendees = group.members.filter((person) => person.days.includes(day));
      const male = attendees.filter((person) => person.gender === "남").length;
      const female = attendees.filter((person) => person.gender === "여").length;
      const byRegion = Object.fromEntries(regions.map((region) => [region, attendees.filter((person) => person.region === region).length]));
      return { group: group.index, total: attendees.length, male, female, byRegion };
    });
    const totals = stats.map((entry) => entry.total);
    const totalAttendees = totals.reduce((sum, value) => sum + value, 0);
    const totalMale = stats.reduce((sum, entry) => sum + entry.male, 0);
    const globalMaleRatio = totalAttendees ? totalMale / totalAttendees : 0;
    maxDayGap = Math.max(maxDayGap, Math.max(...totals) - Math.min(...totals));
    for (const entry of stats) {
      if (entry.total) maxGenderDeviation = Math.max(maxGenderDeviation, Math.abs(entry.male / entry.total - globalMaleRatio));
    }
    for (const region of regions) {
      const values = stats.map((entry) => entry.byRegion[region]);
      maxRegionGap = Math.max(maxRegionGap, Math.max(...values) - Math.min(...values));
    }
    dayStats[day] = { groups: stats, totalAttendees, totalMale, globalMaleRatio };
  }

  const groupSizes = groups.map((group) => group.members.length);
  const leaderCounts = groups.map((group) => group.members.filter((person) => person.isLeader).length);
  return {
    regions,
    dayStats,
    maxDayGap,
    maxGenderDeviation,
    maxRegionGap,
    sizeGap: Math.max(...groupSizes) - Math.min(...groupSizes),
    missingLeaderGroups: leaderCounts.filter((count) => count === 0).length,
    extraLeaderGroups: leaderCounts.filter((count) => count > 1).length,
  };
}

function runAllocation({ rerun = false } = {}) {
  const settings = getSettings();
  const { errors } = validateRoster();
  if (errors.length) {
    updateReadiness();
    elements["notice-area"].scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }

  if (rerun) {
    state.rerunCount += 1;
    elements.seed.value = `${settings.seed.split("-")[0]}-${state.rerunCount}`;
  }
  const current = getSettings();
  const originals = peopleWithNames().map(normalizePerson);
  const solverPeople = originals.map((person) => ({
    ...person,
    days: person.days.filter((day) => current.balanceDays.includes(day)),
  }));

  elements["run-allocation"].disabled = true;
  elements["run-allocation"].querySelector("span").textContent = "조합 계산 중…";
  requestAnimationFrame(() => {
    try {
      const allocation = allocateGroups(solverPeople, {
        groupCount: current.groupCount,
        days: current.balanceDays,
        seed: current.seed,
        // 날짜별 인원을 우선 맞추고, 그 안에서 성비와 노회 분포를 다듬는다.
        weights: {
          headcount: current.weights.headcount * 4,
          gender: current.weights.gender * 2,
          region: current.weights.region,
        },
        maxIterations: Math.max(7000, originals.length * 350),
      });
      const groups = normalizeResultGroups(allocation, originals);
      state.result = { ...allocation, groups, days: current.balanceDays, seed: current.seed };
      renderResults();
      elements.results.hidden = false;
      elements.results.scrollIntoView({ behavior: "smooth", block: "start" });
      saveState();
    } catch (error) {
      setImportWarnings([`편성 중 오류가 발생했습니다: ${error?.message || error}`]);
      updateReadiness();
    } finally {
      elements["run-allocation"].querySelector("span").textContent = "균형 조 편성 시작";
      updateReadiness();
    }
  });
}

function renderResults() {
  if (!state.result) return;
  const { groups, days } = state.result;
  const analysis = analyzeGroups(groups, days);
  state.result.analysis = analysis;
  const assigned = groups.reduce((sum, group) => sum + group.members.length, 0);
  const score = Number(state.result.score);

  elements["result-caption"].textContent = `${assigned}명을 ${groups.length}개 조로 편성했습니다. 재현용 번호: ${state.result.seed}${Number.isFinite(score) ? ` · 최적화 점수 ${score.toFixed(2)}` : ""}`;
  elements["quality-cards"].innerHTML = [
    { label: "배정 인원", value: `${assigned}명`, note: `미배정 0명`, kind: "good" },
    { label: "날짜별 인원 차이", value: `${analysis.maxDayGap}명`, note: "가장 큰 조 − 가장 작은 조", kind: analysis.maxDayGap <= 1 ? "good" : "warn" },
    { label: "최대 성비 편차", value: `${(analysis.maxGenderDeviation * 100).toFixed(1)}%p`, note: "해당 날짜 전체 성비 대비", kind: analysis.maxGenderDeviation <= 0.15 ? "good" : "warn" },
    { label: "노회 인원 차이", value: `${analysis.maxRegionGap}명`, note: "날짜·노회별 최대 차이", kind: analysis.maxRegionGap <= 1 ? "good" : "warn" },
  ].map((card) => `<div class="quality-card ${card.kind}"><span>${card.label}</span><strong>${card.value}</strong><small>${card.note}</small></div>`).join("");

  const resultWarnings = [...new Set((state.result.warnings || []).map((warning) => warning?.message || String(warning)))];
  if (analysis.missingLeaderGroups) resultWarnings.push(`조장이 없는 조가 ${analysis.missingLeaderGroups}개 있습니다.`);
  if (analysis.extraLeaderGroups) resultWarnings.push(`조장이 2명 이상인 조가 ${analysis.extraLeaderGroups}개 있습니다.`);
  if (analysis.maxDayGap > 1) resultWarnings.push(`고정 배치 또는 참석일 조합 때문에 날짜별 인원 차이가 ${analysis.maxDayGap}명 남았습니다.`);
  elements["result-warnings"].innerHTML = resultWarnings.map((warning) => `<div class="notice warning"><b>확인</b><span>${escapeHtml(warning)}</span></div>`).join("");

  renderGroupCards(groups, days, analysis);
  renderDailyStats(groups, days, analysis);
  renderRegionStats(groups, days, analysis);
}

function renderGroupCards(groups, days, analysis) {
  elements["view-cards"].innerHTML = `<div class="group-grid">${groups.map((group) => {
    const sortedMembers = [...group.members].sort((a, b) => Number(b.isLeader) - Number(a.isLeader) || a.name.localeCompare(b.name, "ko"));
    const list = sortedMembers.map((person) => `
      <li class="member-item">
        <span class="member-name" title="${escapeHtml(person.note)}">${escapeHtml(person.name)}${person.isLeader ? '<span class="leader-badge">조장</span>' : ""}</span>
        <span class="gender-tag ${person.gender === "남" ? "male" : "female"}">${escapeHtml(person.gender)}</span>
        <span class="region-tag">${escapeHtml(person.region)}</span>
        <span class="days-text">${escapeHtml(person.days.join("·"))}</span>
      </li>`).join("");
    const dayStrip = days.map((day) => {
      const stat = analysis.dayStats[day].groups.find((entry) => entry.group === group.index);
      return `<div>${escapeHtml(day)}요일<strong>${stat.total}명 · 남 ${stat.male} / 여 ${stat.female}</strong></div>`;
    }).join("");
    return `<article class="group-card">
      <header class="group-card-header"><h3>${group.index}조</h3><span>전체 ${group.members.length}명</span></header>
      <ul class="member-list">${list}</ul>
      <div class="group-day-strip">${dayStrip}</div>
    </article>`;
  }).join("")}</div>`;
}

function renderDailyStats(groups, days, analysis) {
  elements["view-daily"].innerHTML = days.map((day) => {
    const dayData = analysis.dayStats[day];
    const rows = dayData.groups.map((entry) => {
      const ratio = entry.total ? entry.male / entry.total : 0;
      const difference = Math.abs(ratio - dayData.globalMaleRatio);
      return `<tr><td>${entry.group}조</td><td>${entry.total}</td><td>${entry.male}</td><td>${entry.female}</td><td class="${difference <= .15 ? "gap-good" : "gap-warn"}">${(ratio * 100).toFixed(0)}%</td><td>${(difference * 100).toFixed(1)}%p</td></tr>`;
    }).join("");
    const totalFemale = dayData.totalAttendees - dayData.totalMale;
    return `<section class="stats-block">
      <h3>${escapeHtml(day)}요일 인원·성비</h3>
      <div class="stats-table-wrap"><table class="stats-table">
        <thead><tr><th>조</th><th>참석</th><th>남</th><th>여</th><th>남성 비율</th><th>전체 대비</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td>전체</td><td>${dayData.totalAttendees}</td><td>${dayData.totalMale}</td><td>${totalFemale}</td><td>${(dayData.globalMaleRatio * 100).toFixed(0)}%</td><td>—</td></tr></tfoot>
      </table></div>
    </section>`;
  }).join("");
}

function renderRegionStats(groups, days, analysis) {
  elements["view-regions"].innerHTML = days.map((day) => {
    const dayData = analysis.dayStats[day];
    const rows = dayData.groups.map((entry) => `<tr><td>${entry.group}조</td>${analysis.regions.map((region) => {
      const value = entry.byRegion[region] || 0;
      return `<td class="${value === 0 ? "matrix-zero" : ""}">${value}</td>`;
    }).join("")}<td>${entry.total}</td></tr>`).join("");
    const totals = analysis.regions.map((region) => dayData.groups.reduce((sum, entry) => sum + entry.byRegion[region], 0));
    return `<section class="stats-block">
      <h3>${escapeHtml(day)}요일 노회 분포</h3>
      <div class="stats-table-wrap"><table class="stats-table">
        <thead><tr><th>조</th>${analysis.regions.map((region) => `<th>${escapeHtml(region)}</th>`).join("")}<th>합계</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td>전체</td>${totals.map((value) => `<td>${value}</td>`).join("")}<td>${dayData.totalAttendees}</td></tr></tfoot>
      </table></div>
    </section>`;
  }).join("");
}

function exportMemberCsv() {
  if (!state.result) return;
  const rows = [["참가자ID", "조", "이름", "성별", "노회", "참석일", "조장", "고정조", "비고"]];
  for (const group of state.result.groups) {
    for (const person of group.members) {
      rows.push([person.id, `${group.index}조`, person.name, person.gender, person.region, person.days.join(","), person.isLeader ? "예" : "아니오", person.fixedGroup ? `${person.fixedGroup}조` : "", person.note]);
    }
  }
  downloadCsv("조별_편성_결과.csv", rows);
}

function exportStatsCsv() {
  if (!state.result) return;
  const { groups, days, analysis } = state.result;
  const rows = [["날짜", "조", "참석", "남", "여", ...analysis.regions]];
  for (const day of days) {
    for (const entry of analysis.dayStats[day].groups) {
      rows.push([day, `${entry.group}조`, entry.total, entry.male, entry.female, ...analysis.regions.map((region) => entry.byRegion[region])]);
    }
  }
  downloadCsv("날짜별_균형_통계.csv", rows);
}

function attachEvents() {
  document.querySelectorAll("[data-step-target]").forEach((button) => {
    button.addEventListener("click", () => {
      const input = document.getElementById(button.dataset.stepTarget);
      input.value = Math.max(Number(input.min), Math.min(Number(input.max), Number(input.value) + Number(button.dataset.step)));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  });

  for (const key of ["headcount", "gender", "region"]) {
    const input = elements[`${key}-weight`];
    const output = document.getElementById(`${key}-weight-output`);
    const sync = () => {
      output.value = input.value;
      output.textContent = input.value;
      invalidateResult();
      saveState();
    };
    input.addEventListener("input", sync);
    sync();
  }

  for (const input of [elements["group-count"], elements["balance-days"], elements.seed]) {
    input.addEventListener("change", () => {
      if (input === elements["group-count"]) input.value = String(getSettings().groupCount);
      invalidateResult();
      renderPeople();
      saveState();
    });
    input.addEventListener("input", () => { invalidateResult(); updateReadiness(); saveState(); });
  }

  elements["people-body"].addEventListener("input", handlePeopleEdit);
  elements["people-body"].addEventListener("change", handlePeopleEdit);
  elements["people-body"].addEventListener("click", (event) => {
    const button = event.target.closest("[data-delete-person]");
    if (!button) return;
    const row = button.closest("tr");
    state.people = state.people.filter((person) => person.id !== row.dataset.id);
    invalidateResult();
    renderPeople();
    saveState();
  });

  elements["search-people"].addEventListener("input", renderPeople);
  document.getElementById("add-person").addEventListener("click", () => {
    state.people.push(emptyPerson());
    invalidateResult();
    renderPeople();
    elements["people-body"].querySelector("tr:last-child input")?.focus();
  });
  document.getElementById("load-demo").addEventListener("click", () => applyImportedPeople(demoPeople(), ["예시 데이터입니다. 실제 명단으로 교체해 주세요."]));

  document.getElementById("open-paste").addEventListener("click", () => {
    elements["paste-panel"].hidden = false;
    elements["paste-input"].focus();
  });
  document.getElementById("close-paste").addEventListener("click", () => { elements["paste-panel"].hidden = true; });
  document.getElementById("apply-paste").addEventListener("click", () => {
    const { people, warnings } = parsePeople(elements["paste-input"].value);
    if (!people.length) {
      setImportWarnings(warnings);
      updateReadiness();
      return;
    }
    applyImportedPeople(people, warnings, elements["append-import"].checked);
    elements["paste-panel"].hidden = true;
  });

  elements["file-input"].addEventListener("change", async () => {
    const [file] = elements["file-input"].files;
    if (!file) return;
    const { people, warnings } = parsePeople(await file.text());
    if (people.length) applyImportedPeople(people, warnings);
    else {
      setImportWarnings(warnings.length ? warnings : ["읽을 수 있는 참가자가 없어 기존 명단을 유지했습니다."]);
      updateReadiness();
    }
    elements["file-input"].value = "";
  });

  document.getElementById("load-source").addEventListener("click", async () => {
    try {
      const response = await fetch("./data/sample_participants.csv", { cache: "no-store" });
      if (!response.ok) throw new Error("샘플 명단 파일을 찾지 못했습니다.");
      const { people, warnings } = parsePeople(await response.text());
      applyImportedPeople(people, [
        ...warnings,
        "공개 배포용 익명 샘플입니다. 실제 명단은 표 붙여넣기나 CSV 열기로 가져와 주세요.",
      ]);
    } catch (error) {
      setImportWarnings([error.message]);
      updateReadiness();
    }
  });

  document.getElementById("download-template").addEventListener("click", () => {
    downloadCsv("조편성_입력양식.csv", [
      ["이름", "성별", "노회", "참석일", "조장", "고정조", "비고"],
      ["홍길동", "남", "서울", "수,목,금", "예", "", "예시 행 — 삭제 후 사용"],
    ]);
  });

  elements["run-allocation"].addEventListener("click", () => runAllocation());
  document.getElementById("rerun-allocation").addEventListener("click", () => runAllocation({ rerun: true }));
  document.getElementById("export-members").addEventListener("click", exportMemberCsv);
  document.getElementById("export-stats").addEventListener("click", exportStatsCsv);
  document.getElementById("print-results").addEventListener("click", () => window.print());

  document.querySelectorAll("[data-result-view]").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll("[data-result-view]").forEach((tab) => tab.classList.toggle("active", tab === button));
      for (const view of ["cards", "daily", "regions"]) {
        document.getElementById(`view-${view}`).hidden = view !== button.dataset.resultView;
      }
    });
  });

  document.getElementById("reset-all").addEventListener("click", () => {
    if (!window.confirm("입력한 명단과 결과를 모두 지울까요?")) return;
    state.people = [];
    state.result = null;
    state.importWarnings = [];
    try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* 저장소가 차단된 환경 */ }
    elements.results.hidden = true;
    renderPeople();
  });
}

function handlePeopleEdit(event) {
  const field = event.target.dataset.field;
  if (!field) return;
  const row = event.target.closest("tr");
  const person = state.people.find((entry) => entry.id === row.dataset.id);
  if (!person) return;
  if (field === "isLeader") person[field] = event.target.checked;
  else if (field === "days") person[field] = normalizeDays(event.target.value);
  else if (field === "fixedGroup") person[field] = event.target.value ? Number(event.target.value) : null;
  else person[field] = event.target.value.trim();
  invalidateResult();

  if (["name", "gender", "region", "days"].includes(field)) {
    const missing = field === "days" ? !person.days.length : !person[field];
    event.target.classList.toggle("missing-field", missing);
  }
  elements["people-count"].textContent = String(peopleWithNames().length);
  updateRegionOptions();
  updateReadiness();
  saveState();
}

restoreState();
attachEvents();
renderPeople();
