const API_ROOT = "/2026/api";

const elements = {
  voteView: document.querySelector("#vote-view"),
  resultsView: document.querySelector("#results-view"),
  form: document.querySelector("#vote-form"),
  fieldset: document.querySelector("#menu-fieldset"),
  submit: document.querySelector("#vote-submit"),
  retry: document.querySelector("#retry-poll"),
  voteStatus: document.querySelector("#vote-status"),
  resultSummary: document.querySelector("#result-summary"),
  resultList: document.querySelector("#result-list"),
  resultStatus: document.querySelector("#result-status"),
  refresh: document.querySelector("#refresh-results"),
  storageNote: document.querySelector("#storage-note"),
};

const state = {
  open: false,
  myVote: null,
  submitting: false,
  storage: null,
};

function formatPrice(value) {
  return `₩${new Intl.NumberFormat("ko-KR").format(Number(value) || 0)}`;
}

async function apiRequest(path, options = {}) {
  const response = await fetch(`${API_ROOT}${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    ...options,
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const error = new Error(payload.error || "요청을 처리하지 못했습니다.");
    error.status = response.status;
    throw error;
  }
  return payload;
}

function setStatus(target, message, { error = false } = {}) {
  target.textContent = message;
  target.classList.toggle("error", error);
  target.setAttribute("role", error ? "alert" : "status");
}

function showStorageMode(storage) {
  state.storage = storage;
  elements.storageNote.hidden = false;
  if (storage === "neon") {
    elements.storageNote.textContent = "투표는 Neon 데이터베이스에 실시간으로 저장되고 있습니다.";
    return;
  }
  elements.storageNote.textContent = "Neon 연결 전 임시 저장 모드입니다. 서버를 다시 시작하면 이 투표 결과는 초기화됩니다.";
}

function selectedRadio() {
  return elements.form.querySelector('input[name="menu"]:checked');
}

function updateSubmitState() {
  const choice = selectedRadio();
  elements.submit.disabled = state.submitting || !state.open || !choice;
  if (state.submitting) {
    elements.submit.textContent = "투표를 저장하는 중…";
  } else if (!state.open) {
    elements.submit.textContent = "투표가 종료되었습니다";
  } else if (!choice) {
    elements.submit.textContent = "메뉴를 선택해 주세요";
  } else if (state.myVote) {
    elements.submit.textContent = choice.value === state.myVote ? "현재 선택 유지하기" : "선택 변경하기";
  } else {
    elements.submit.textContent = "이 메뉴에 투표하기";
  }
}

function applyPollItems(items = []) {
  const itemById = new Map(items.map((item) => [item.id, item]));
  for (const option of document.querySelectorAll(".menu-option")) {
    const item = itemById.get(option.dataset.menuId);
    if (!item) {
      option.hidden = true;
      continue;
    }
    option.hidden = false;
    option.querySelector(".menu-name").textContent = item.name;
    option.querySelector(".menu-price").textContent = formatPrice(item.priceKrw);
  }
}

function currentChoiceName() {
  const selected = document.querySelector(`.menu-option[data-menu-id="${state.myVote}"] .menu-name`);
  return selected?.textContent || "선택한 메뉴";
}

async function loadPoll() {
  elements.fieldset.disabled = true;
  elements.retry.hidden = true;
  setStatus(elements.voteStatus, "투표 상태를 확인하고 있습니다.");
  try {
    const payload = await apiRequest("/poll");
    state.open = Boolean(payload.open);
    state.myVote = payload.myVote || null;
    applyPollItems(payload.items);
    if (state.myVote) {
      const radio = elements.form.querySelector(`input[value="${state.myVote}"]`);
      if (radio) radio.checked = true;
    }
    elements.fieldset.disabled = !state.open;
    showStorageMode(payload.storage);
    if (!state.open) {
      setStatus(elements.voteStatus, "이 투표는 종료되었습니다. 결과 화면에서 최종 집계를 확인할 수 있습니다.");
    } else if (state.myVote) {
      setStatus(elements.voteStatus, `현재 ‘${currentChoiceName()}’에 투표했습니다. 다른 메뉴를 고르면 선택을 바꿀 수 있습니다.`);
    } else {
      setStatus(elements.voteStatus, "아직 투표하지 않았습니다.");
    }
  } catch (error) {
    state.open = false;
    elements.retry.hidden = false;
    setStatus(elements.voteStatus, error.message, { error: true });
  }
  updateSubmitState();
}

async function submitVote(event) {
  event.preventDefault();
  const choice = selectedRadio();
  if (!choice || state.submitting || !state.open) return;
  state.submitting = true;
  updateSubmitState();
  setStatus(elements.voteStatus, "선택한 메뉴를 저장하고 있습니다.");
  try {
    const payload = await apiRequest("/vote", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ menuId: choice.value }),
    });
    state.myVote = payload.myVote;
    showStorageMode(payload.storage);
    setStatus(elements.voteStatus, `투표가 완료되었습니다. ‘${currentChoiceName()}’을 선택했습니다.`);
  } catch (error) {
    if (error.status === 428) {
      setStatus(elements.voteStatus, `${error.message} 잠시 후 자동으로 다시 준비합니다.`, { error: true });
      await loadPoll();
    } else {
      setStatus(elements.voteStatus, error.message, { error: true });
    }
  } finally {
    state.submitting = false;
    updateSubmitState();
  }
}

function createResultRow(item, totalVotes, highestCount) {
  const row = document.createElement("article");
  row.className = "result-row";

  const head = document.createElement("div");
  head.className = "result-head";
  const name = document.createElement("span");
  name.className = "result-name";
  name.textContent = item.name;
  const price = document.createElement("span");
  price.className = "result-price";
  price.textContent = formatPrice(item.priceKrw);
  head.append(name, price);

  const percentage = totalVotes ? Math.round((item.voteCount / totalVotes) * 100) : 0;
  const meta = document.createElement("div");
  meta.className = "result-meta";
  const count = document.createElement("span");
  count.textContent = `${item.voteCount}표 · ${percentage}%`;
  const rank = document.createElement("span");
  rank.className = "result-rank";
  rank.textContent = highestCount > 0 && item.voteCount === highestCount ? "현재 1위" : "";
  meta.append(count, rank);

  const progress = document.createElement("progress");
  progress.className = "result-progress";
  progress.max = Math.max(totalVotes, 1);
  progress.value = item.voteCount;
  progress.setAttribute("aria-label", `${item.name} ${item.voteCount}표, ${percentage}%`);

  row.append(head, meta, progress);
  return row;
}

function renderResults(payload) {
  const items = Array.isArray(payload.items) ? payload.items : [];
  const totalVotes = Number(payload.totalVotes) || 0;
  const highestCount = Math.max(0, ...items.map((item) => Number(item.voteCount) || 0));
  elements.resultSummary.textContent = `총 ${totalVotes}표 · 실시간 집계`;
  elements.resultList.replaceChildren(...items.map((item) => createResultRow(item, totalVotes, highestCount)));
  showStorageMode(payload.storage);
}

async function loadResults({ announce = false } = {}) {
  elements.refresh.disabled = true;
  if (announce) setStatus(elements.resultStatus, "최신 결과를 확인하고 있습니다.");
  try {
    const payload = await apiRequest("/results");
    renderResults(payload);
    setStatus(elements.resultStatus, announce ? "최신 결과로 새로고침했습니다." : "");
  } catch (error) {
    elements.resultSummary.textContent = "결과를 불러오지 못했습니다.";
    setStatus(elements.resultStatus, error.message, { error: true });
  } finally {
    elements.refresh.disabled = false;
  }
}

function showCurrentRoute() {
  const isResults = /^\/2026\/results\/?$/.test(window.location.pathname);
  elements.voteView.hidden = isResults;
  elements.resultsView.hidden = !isResults;
  if (isResults) {
    document.title = "2026 조식 투표 결과";
    loadResults();
  } else {
    loadPoll();
  }
}

elements.form.addEventListener("change", () => {
  updateSubmitState();
  if (selectedRadio()) setStatus(elements.voteStatus, "선택을 저장하려면 아래 투표 버튼을 눌러주세요.");
});
elements.form.addEventListener("submit", submitVote);
elements.retry.addEventListener("click", loadPoll);
elements.refresh.addEventListener("click", () => loadResults({ announce: true }));

showCurrentRoute();
