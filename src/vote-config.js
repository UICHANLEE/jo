export const VOTE_EVENT = Object.freeze({
  slug: "2026",
  title: "조식",
  subtitle: "오늘 아침, 가장 먹고 싶은 메뉴를 골라주세요.",
});

export const VOTE_MENU_ITEMS = Object.freeze([
  Object.freeze({
    id: "scallop_mallow_soup",
    name: "가리비 아욱국",
    priceKrw: 16000,
    sortOrder: 1,
  }),
  Object.freeze({
    id: "beef_bone_ugeoji_soup",
    name: "사골 우거지 해장국",
    priceKrw: 16000,
    sortOrder: 2,
  }),
  Object.freeze({
    id: "abalone_seaweed_soup",
    name: "전복 미역국",
    priceKrw: 16000,
    sortOrder: 3,
  }),
]);

export const VOTE_MENU_IDS = new Set(VOTE_MENU_ITEMS.map((item) => item.id));
