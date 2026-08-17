import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

import { normalizeDays, parseDelimited, parsePeople, toCsv } from "../src/csv.js";

test("참석 기간과 혼합 표기를 날짜 목록으로 정규화한다", () => {
  assert.deepEqual(normalizeDays("수~금"), ["수", "목", "금"]);
  assert.deepEqual(normalizeDays("목~토"), ["목", "금", "토"]);
  assert.deepEqual(normalizeDays("수, 금"), ["수", "금"]);
  assert.deepEqual(normalizeDays("수목금"), ["수", "목", "금"]);
  assert.deepEqual(normalizeDays("수요일, 목요일"), ["수", "목"]);
  assert.deepEqual(normalizeDays("수요일~금요일"), ["수", "목", "금"]);
});

test("엑셀에서 복사한 TSV 명단을 표준 참가자로 읽는다", () => {
  const input = [
    "참가자ID\t이름\t성별\t노회\t참석일\t조장\t고정조\t비고",
    "P001\t테스트인물A\t남\t부산\t금~토\t예\t3조\t동명이인",
    "P002\t테스트인물B\t여\t부산\t목,금\t아니오\t\t",
  ].join("\n");
  const { people, warnings } = parsePeople(input);
  assert.equal(warnings.length, 0);
  assert.equal(people.length, 2);
  assert.equal(people[0].id, "P001");
  assert.deepEqual(people[0].days, ["금", "토"]);
  assert.equal(people[0].fixedGroup, 3);
  assert.equal(people[0].isLeader, true);
});

test("따옴표와 쉼표가 있는 CSV를 손실 없이 왕복한다", () => {
  const rows = [["이름", "비고"], ["홍길동", "서울, 19기"], ["김\"별", "줄1\n줄2"]];
  assert.deepEqual(parseDelimited(toCsv(rows)), rows);
});

test("CSV로 내보낼 때 스프레드시트 수식 주입을 막는다", () => {
  const csv = toCsv([["이름", "비고"], ["홍길동", "=HYPERLINK(\"https://example.com\")"], ["김별", "+1-555-0100"]]);
  const rows = parseDelimited(csv);
  assert.equal(rows[1][1], "'=HYPERLINK(\"https://example.com\")");
  assert.equal(rows[2][1], "'+1-555-0100");
});

test("잘못된 고정조 숫자를 일부만 잘라서 받아들이지 않는다", () => {
  const input = [
    "이름,성별,노회,참석일,고정조",
    "가,남,서울,수,-1조",
    "나,여,부산,목,1.5조",
    "다,남,영남,금,3조",
  ].join("\n");
  const { people, warnings } = parsePeople(input);
  assert.deepEqual(people.map(({ fixedGroup }) => fixedGroup), [null, null, 3]);
  assert.equal(warnings.length, 2);
});

test("공개용 익명 샘플 명단을 손실 없이 읽는다", async () => {
  const text = await fs.readFile(new URL("../data/sample_participants.csv", import.meta.url), "utf8");
  const { people, warnings } = parsePeople(text);
  assert.equal(warnings.length, 0);
  assert.equal(people.length, 12);
  assert.equal(people.filter(({ isLeader }) => isLeader).length, 3);
  assert.equal(people.filter(({ gender }) => !gender).length, 0);
  assert.equal(people.filter(({ days }) => !days.length).length, 0);
  assert.equal(people.filter(({ fixedGroup }) => fixedGroup).length, 0);
  assert.ok(people.every(({ name }) => /^참가자\d{2}$/.test(name)));
});
