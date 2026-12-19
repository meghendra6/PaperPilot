/** Reader chrome follows Zotero, independently of the model response language. */
export function isReaderKorean() {
  const language = typeof Zotero === "undefined" ? "" : Zotero.locale;
  return /^ko(?:[-_]|$)/i.test(language || "");
}

export function tr(english: string, korean: string) {
  return isReaderKorean() ? korean : english;
}

const labels: Record<string, string> = {
  Explain: "해설",
  Simpler: "쉽게",
  Example: "예시",
  Math: "수식 풀이",
  Evidence: "근거",
  Draw: "그림",
  "Trace concept": "개념 추적",
  Summarize: "요약",
  Translate: "번역",
  Critique: "비평",
  Tools: "도구",
  "Paper overview": "논문 개요",
  "Reading map": "읽기 지도",
  "Last answer": "마지막 답변",
  "Resume reading": "이어서 읽기",
  Search: "검색",
  Resume: "이어보기",
  Study: "읽기",
  Actions: "작업",
  "/ Actions": "/ 작업",
  Close: "닫기",
  More: "더보기",
  Default: "기본",
  Short: "짧게",
  Detailed: "자세히",
  "This chat": "현재 대화",
  "This paper": "이 논문",
  "All chats": "모든 대화",
  "New chat": "새 대화",
  "Save to note": "노트에 저장",
  "Review later": "다시 볼 질문",
  "Add to glossary": "용어집에 추가",
  "Edit question": "질문 편집",
  "New conversation from here": "여기서 새 대화 시작",
  "Pin for later questions": "이후 질문에 사용",
  "Send comparison question": "비교 질문 보내기",
  "Summarize chat": "대화 요약",
  "Return to reading": "읽기로 돌아가기",
  "This conversation": "현재 대화",
  "Saved conversations": "저장한 대화",
  "Stopping…": "중지 중…",
  "Save note": "노트 저장",
  Pinned: "고정됨",
  "Trace-concept": "개념 추적",
  "Show-evidence": "근거 확인",
  Expand: "확대",
  Interactive: "상호작용",
  Illustration: "그림",
  "3D tensor": "3D 텐서",
  "Flow diagram": "흐름도",
  Sketch: "스케치",
  Pen: "펜",
  Undo: "실행 취소",
  Clear: "지우기",
  Rotate: "회전",
  Copy: "복사",
  Edit: "편집",
  Retry: "재시도",
  Pin: "고정",
  Unpin: "고정 해제",
  "Copy Markdown": "마크다운 복사",
  "Add to note": "노트에 추가",
  "View sources": "출처 보기",
  "Message details": "메시지 정보",
  "Run details": "실행 정보",
  "Summarize conversation": "대화 요약",
  "Response length": "답변 길이",
  Send: "보내기",
  Stop: "중지",
  Cancel: "취소",
};
export function readerLabel(english: string) {
  return isReaderKorean() &&
    Object.prototype.hasOwnProperty.call(labels, english)
    ? labels[english]
    : english;
}
