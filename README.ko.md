# Paper Pilot for Zotero 7-11

> Languages: [English](./README.md) | [한국어](./README.ko.md) | [简体中文](./README.zh-CN.md) | [繁體中文](./README.zh-TW.md)

**Paper Pilot는 Zotero 7-11 PDF 리더를 AI 기반 논문 워크벤치로 바꿔줍니다.**

Paper Pilot는 Zotero 7-11 PDF 리더를 위한 AI 읽기 워크벤치입니다. Zotero 안에서 논문별 채팅 패널, 구조화된 논문 도구, 에이전트 주도 검증형 선행연구 탐색, 로컬 CLI 기반 AI 실행 기능을 제공합니다.

![Zotero 7-11](https://img.shields.io/badge/Zotero-7--11-cc2936) ![Node 22.18+](https://img.shields.io/badge/Node-22.18%2B-339933) ![Java 11+](https://img.shields.io/badge/Java-11%2B-007396) ![License](https://img.shields.io/badge/License-AGPL--3.0--or--later-blue) ![Engines](https://img.shields.io/badge/Engines-Codex%20CLI%20%7C%20Claude%20Code%20%7C%20Antigravity%20CLI-6f42c1)

## Research Studio

프로젝트의 **Open Studio** 창(Research Studio)에서 원본 형식 문서, DOCX 편집기, Markdown·소스
편집, 데이터 표와 실행 가능한 노트북을 다룹니다. 프로젝트 AI는 선택한 파일의
버전을 기록하고 변경 제안을 개별 검토 후 적용합니다. Codex CLI, Claude Code, Antigravity CLI와
로컬 루프백 모델 엔드포인트를 선택할 수 있으며, 네트워크 추론은
명시적으로 실행되고 API 키는 열린 창에만 유지됩니다. 노트북은 `jupyter-client`,
`ipykernel`이 설치된 Python 환경을 설정해야 하며 R은 `IRkernel`도 필요합니다.
코드는 Run을 선택했을 때 로컬 계정 권한으로 실행됩니다.

위 기능은 소스에 구현되어 있습니다. 검증 범위는 빌드·모델·문서 형식별로
구분하며, 브라우저 검사와 실제 Zotero·Word 왕복 검증은 별도입니다.
[전체 범위와 검증 계약](./docs/research-studio-spec.md),
[런타임 점검표](./docs/manual-qa.md)를 참고하세요.

로컬 PDF 빌드는 Tectonic(`.tex`), Typst(`.typ`), MyST와 Typst(Markdown)를 사용하며 설정에서 실행 파일 경로를 지정합니다. 없는 패키지·템플릿은 다운로드가 필요할 수 있습니다. 로컬 프로젝트 묶음은 모든 문서의 현재 버전, 96 MiB에 들어가는 만큼의 최근 버전 이력, 대화, 과거 연구 기록을 포함하며 새 프로젝트로 복원한 뒤 Zotero 소스를 명시적으로 다시 연결합니다. Zotero 첨부파일 원본과 실행 환경은 별도입니다. DOCX는 Word 인용 필드와 명시적인 CSL 갱신을 지원하며, Word에서 갱신하면 Word의 서식 엔진을 사용합니다. 클라우드 협업·동기화는 보류합니다.

Studio는 Word 각주·미주·목차·캡션 필드, 적용 전 AI 제안 수정, 노트북 결과 출처 확인, 프로젝트 연결 보기도 제공합니다. 이름을 바꾸면 지원하는 리터럴 참조 경로를 함께 갱신하며 코드가 동적으로 만드는 경로는 추측하지 않습니다. 결과 출처 화면에서 실행한 셀·출력·캡처한 입력의 변경을 확인할 수 있습니다. Zotero 참고문헌은 Research Workspace에서 현재 검증된 근거 구절로 연결됩니다.

DOCX 또는 저장한 학술지 템플릿을 열고 **Assistant → Draft paper**를 선택하세요. 근거 파일을 선택하고 주제·논문 유형·학술지 요구사항을 입력한 뒤 전송합니다. 연결된 모델의 초안을 검토·수정하여 적용하면 제목·절·본문 스타일을 갖춘 문단이 문서 끝에 추가되고 새 버전으로 저장됩니다. 기존 내용은 보존되며 부족한 근거와 인용은 자리표시자로 남습니다. 실제 인용 필드는 References에서 추가하세요. [논문 초안 작성 안내](./docs/academic-drafting.md)를 참고하세요. 논문은 요청·자료의 언어와 무관하게 학술 영어를 기본으로 작성하고, 대화와 설명은 사용자의 언어를 따릅니다. 다른 논문 언어는 명시적으로 요청할 때 적용합니다.

**New document**는 용도별 문서 형식과 Blank·기본·저장 템플릿을 제공하고 생성할 파일 이름을 미리 보여 줍니다. Assistant에는 provider·모델 선택기가 항상 표시되며, History에서 대화를 재개하고 입력창 위의 문맥 파일 칩을 추가·제거할 수 있습니다.

## 논문을 읽으며 대화하기

빈 채팅에서 **Paper overview**를 누르면 리더 안에서 AI가 정리한 개요를 볼 수 있습니다. **Reading map**에서 원문을 훑어보고 **Trace argument**를 눌러 연구 질문과 방법, 결과, 한계가 어떻게 이어지는지 물어보세요. **Tools**에서는 Workbench, 관련 논문, 이전 대화를 열 수 있습니다.

- **구절을 선택해 질문하기** — 입력창 위에 현재 선택한 구절이 표시됩니다. **Pin**을 누르면 다른 곳을 선택해도 다음 질문에 그 구절을 사용합니다. 구절을 빼려면 **Whole PDF**, 새 선택을 다시 따라가려면 **Follow**를 누르세요. 답변을 기다리면서 다음 질문을 작성하거나 **/ Actions**로 질문을 시작할 수 있습니다.
- **채팅에서 더 깊이 읽기** — 마지막 답변 아래 **Follow up**을 펼쳐 보세요. **Simpler**는 쉬운 설명, **Example**은 단계별 예시, **Evidence**는 논문의 근거와 한계, **Quiz me**는 개념을 응용하는 문제 한 개를 요청합니다. 하나를 고르면 원래 질문의 앞부분(최대 320자)과 당시 선택한 구절을 바탕으로 바로 전송합니다. 새로 선택한 구절과 작성 중인 초안은 그대로 남습니다. 퀴즈에는 채팅으로 답하세요.
- **채팅 옵션 열기** — **Study** 옆 **⋯**에서 답변 길이와 문맥 정보를 확인하고 **Search**와 **Resume**을 열 수 있습니다. **Resume**은 이어 볼 대화가 있을 때 나타납니다. 메뉴를 닫아도 선택한 구절과 경고는 보입니다.
- **읽던 곳 찾기** — 질문에 표시된 쪽수를 누르면 원문으로 돌아갑니다. **Search**에서 이 논문의 현재 대화나 저장한 대화에 나온 질문·답변·구절을 찾으세요. **Resume**에서 마지막 질문의 페이지와 답변이 남아 있으면 바로 열 수 있습니다. **Summarize chat**은 주요 개념과 남은 질문을 정리합니다. 질문만 저장하는 모드에서는 사용할 수 없습니다. 빈 채팅에서는 **Resume reading**으로 가장 최근에 저장한 대화를 엽니다.
- **근거 확인하기** — 인용 버튼을 누르면 PDF에서 해당 문구를 다시 대조한 뒤 이동합니다. 일치한 위치에서 주변 문장까지 읽고 AI의 해석이 맞는지 확인하세요. 재시도할 때는 원래 PDF와 실행 설정을 유지합니다. 메시지의 **More**에서 질문 편집, 새 대화 시작, 이후 질문에 쓸 문맥 고정, 프로젝트로 비교 질문 보내기도 할 수 있습니다.

### 논문별로 용어와 질문 정리하기

- **Study → Map**에서 추출된 본문의 절, 그림·표 캡션, 번호가 있는 수식을 찾습니다. 항목을 펼쳐 원문을 열거나 해설을 요청하세요. 스캔본처럼 텍스트 추출이 어려운 PDF에서는 일부 항목이 빠질 수 있습니다.
- **Explain it yourself**에서 연구 질문, 저자의 답과 논리, 구체적인 근거, 결론이 성립하는 조건을 자기 말로 적어 보세요. **Hint**로 단서를 얻고 **Check the paper**가 보이면 원문과 대조하세요. 선택한 구절이나 지도 항목을 펼쳐 시작하면 해당 부분에 맞는 질문이 나옵니다. 예를 들어 수식은 의미와 기호를 설명하고, 유도 과정을 한 단계 재현한 뒤 특수한 경우를 점검합니다.
- **Review answers**에서 작성한 내용을 고치거나 **Copy notes**로 복사할 수 있습니다. 초안은 자동 저장되지 않습니다. **Check with AI**를 누르면 작성한 단계만 이 논문의 채팅으로 전송하며, 일반 채팅 기록 설정이 적용됩니다.
- 그림·표·알고리즘·수식에서 **Mentions**를 누르면 같은 번호를 명시한 본문을 최대 12곳까지 찾아 원문으로 연결합니다. 예를 들어 `Eq. (3)`을 찾을 때 `(3)`만 있는 문장은 제외합니다. 추출된 본문만 검색하므로 누락될 수 있습니다.
- **More → Add to glossary**에서 용어·기호, 이 논문에서의 뜻, 텐서의 차원이나 형상, 연결할 구절을 확인하고 저장하세요. 같은 기호라도 뜻이 다르면 별도 항목으로 저장해 **Study → Glossary**에서 찾아볼 수 있습니다.
- **Glossary → Practice**에서 검색 결과에 남은 용어의 뜻을 먼저 떠올려 보세요. **Reveal**로 저장한 뜻과 구절을 확인한 뒤 **Got it** 또는 **Again**을 고릅니다. **Retry missed**로 놓친 항목만 다시 풀 수 있습니다. AI를 호출하지 않으며 연습 결과는 저장하지 않습니다.
- **More → Review later**에서 질문 내용을 확인하고 저장하세요. **Study → Review**에서 원문이나 연결된 이전 답변을 열고 다시 질문할 수 있습니다. 이해한 질문은 해결로 표시하거나 삭제하세요.

질문과 답변을 모두 저장하는 설정에서는 용어와 질문을 확인된 PDF 버전별로 내 컴퓨터에 저장합니다. 대화 기록과 따로 보관하므로 **Study**에서 직접 삭제하세요. 그 밖의 설정이거나 PDF 버전을 확인할 수 없으면 Zotero를 다시 시작할 때 사라집니다.

### 그림으로 이해하기

“커널의 폭에 따라 가중치가 어떻게 달라지는지 그려 줘. 폭은 내가 바꿔 볼 수 있게 해 줘”처럼 요청해 보세요. AI는 수식·인용 사이에 곡선과 도형, 글자, 여러 겹의 그림을 자유롭게 배치하고 슬라이더나 단계별 설명을 더할 수 있습니다. `/draw`를 입력한 뒤 Enter를 누르면 질문을 편집할 수 있습니다. 3D 텐서는 드래그하거나 **Rotate**에 초점을 두고 좌우 화살표로 돌려 보세요.

**Expand** 버튼을 누르면 PDF를 계속 읽으면서 그림을 볼 수 있습니다. 그림 창의 제목을 드래그해 옮기세요. **Pen**으로 그은 선은 창을 닫으면 사라집니다. 채팅 답변에서 **More → Save to note**를 누르면 그림 설명과 함께 현재 모습을 정적 PNG로 첨부할 수 있습니다. **Copy**하면 그림을 그리는 명령이 텍스트로 남습니다. 전체 대화 기록을 다시 열면 그림은 초기 설정으로 돌아갑니다.

AI가 그린 그림과 예시 수치는 논문 원문과 대조하세요. 그림 안의 스크립트와 외부 리소스는 차단됩니다. 그림이 표시되지 않으면 접힌 원문을 확인하거나 다시 그려 달라고 요청하세요.

### 프로젝트와 대화 기록

프로젝트 받은 편지함에는 검색 결과에서 찾은 논문 중 PDF가 없는 후보도 보관할 수 있습니다. 기존 Zotero 항목과 해당 PDF를 연결한 뒤에는 논문 선별, 읽기 진행, 이해도를 따로 관리하세요. 저장한 프로젝트 자료는 라이브러리에서 다시 선택할 필요가 없습니다.

초안은 메모리에만 유지됩니다. 대화 저장 설정은 메타데이터에도 적용됩니다. 질문만 저장하는 모드에서는 후속 질문에 AI 요약과 고정한 답변을 포함하지 않습니다. CLI 기록은 별도로 관리됩니다. 사용할 수 있는 엔진은 설치한 CLI와 계정에 따라 달라집니다. 실행에 실패하면 오류를 알리고 다른 엔진으로 자동 전환하지 않습니다. [아키텍처](./docs/architecture.md#chat-request-identity-and-continuity), [평가 결과](./docs/chat-context-evaluation.md), [실제 환경 검증 목록](./docs/manual-qa.md)을 참고하세요.

## 한눈에 보기

- Zotero Reader 안에서 바로 사용하는 AI 채팅
- **Codex CLI**, **Claude Code**, **Antigravity CLI** 중 선택
- brief, compare, contributions, limitations, follow-ups를 위한 구조화된 논문 워크벤치
- **OpenDataLoader PDF** 기반 구조화 PDF 워크스페이스 추출
- Codex CLI 웹 검색으로 선행연구를 찾고 공식 출판 근거와 함께 세 범주로 결과 확인
- **Critical Read** — 독자 판단을 우선하는 7단계 비판적 논문 읽기와 최종 리포트
- auto-highlight 및 저장되는 논문 단위 세션 기록 지원
- **Paper Mastery** — 다회차 소크라테스식 이해도 점검 후 Markdown 학습 리포트 생성
- 자동 테스트와 Zotero 7~11에서 확인한 주요 동작을 [수동 QA 문서](./docs/manual-qa.md)에 기록했습니다. 전체 버전과 엔진 조합은 추가 확인이 필요합니다.

## 통합 Research Workspace

Research Workspace는 Paper Pilot 본체에 포함되며 동일한 로컬 엔진 선택·논문 추출·실행 생명주기를 사용합니다. 선택 항목이 0개·1개·여러 개여도 유지되는 모델리스 프로젝트 창에서 screening, claim–evidence ledger, 비교·감사·mastery·citation workflow, citation/reference health, contradiction/gap 검토, 프로젝트별 export, 로컬 Living Review 변경 인박스와 편집 가능한 다섯 가지 프로젝트 템플릿을 제공합니다. 프로젝트 템플릿 preset은 추천 capability만 강조하며 분석을 자동 실행하거나 다른 capability를 숨기지 않습니다. export에는 변경 불가능한 템플릿 snapshot과 현재 assumptions가 함께 포함됩니다. Citation & Reference Health는 현재 저장된 citation·methodology·reproducibility artifact, 로컬 Zotero correction/retraction 메타데이터 신호, 선택적인 제한된 초안 excerpt를 이용해 로컬 체크리스트를 만들며 종합 truth score는 만들지 않습니다. Living Review는 Zotero 첨부파일과 annotation의 메타데이터만 확인하며 본문을 읽거나 모델·네트워크를 호출하지 않습니다. 안전한 Zotero collection/tag 동기화는 기존 collection과 기존 tag에 대한 단방향 추가만 전체 preview와 preview-bound approval token 뒤에 수행하고, transaction 전에 별도의 revisioned receipt를 기록하며, Zotero transaction 지원이 없으면 fail closed합니다. undo는 receipt가 소유한 추가만 제거하며 Zotero item·collection·tag를 생성·삭제하거나 bibliographic field, PDF, note, attachment, annotation을 쓰지 않습니다. **Tools → Open Research Workspace…**, 라이브러리 항목 context menu, Workbench의 **Research Workspace** 버튼에서 열 수 있습니다. 분석이 실행 중일 때 프로젝트를 떠나거나 창을 닫으면 취소하기 전에 확인합니다. 일부만 성공한 실행은 실패한 논문을 알려 주고 **Resume**을 제공합니다. 보관한 프로젝트는 다시 열거나 복원할 수 있습니다. Paper Pilot XPI 하나만 설치하면 되며 companion add-on과 Research Monitor는 없습니다.

활성·보관 프로젝트 카드 또는 **Settings**의 **Delete project…**에서 프로젝트를 영구 삭제할 수 있습니다. Studio 문서·버전·대화·분석 결과·프로젝트 관리 내보내기 파일과 소유권이 확인된 실행·임시 파일을 함께 정리합니다. 진행 중인 작업과 프로세스 종료를 확인한 뒤 삭제하며, 저장하지 않은 Studio 창 닫기를 취소하면 삭제도 중단됩니다. 정리에 실패하면 목록에서 다시 삭제를 시도할 수 있습니다. Zotero 원본 항목·첨부파일, 별도로 저장한 파일, 공용 캐시는 유지합니다. 이전 버전이 프로젝트 소유 정보를 남기지 않은 평면 내보내기 파일과 임시 작업 폴더는 안전하게 구분할 수 없어 보존합니다.

### 시작하기

1. Zotero 라이브러리에서 PDF가 있는 논문을 12편까지 선택하세요. 마우스 오른쪽 버튼을 누르고 **Open Research Workspace…**를 고르세요.
2. **Selected in Zotero**에서 **Create project with N papers**를 누르세요. 기존 프로젝트에 추가할 수도 있습니다. 이 단계에서 Paper Pilot이 PDF를 컴퓨터에서 읽으며, 모델은 아직 실행하지 않습니다.
3. 프로젝트가 **Analyze** 탭에서 열리고 분석 도구가 바로 준비됩니다. 논문 비교, Evidence Matrix, 종합 답변, 논문 한 편의 감사를 실행할 수 있습니다. 결과는 **Results**에 저장됩니다.
4. **Papers**에는 읽기 진행 상황과 screening이 있습니다. **Checks**에는 contradiction, citation health, Living Review 점검이 있습니다. **Settings**에는 프로젝트 정보, export, Zotero 동기화가 있습니다.
5. **Open Studio**를 누르면 Research Studio에서 프로젝트를 정리할 수 있습니다. 초안 작성, 프로젝트 Zotero 논문 인용, 노트북, 프로젝트 assistant를 제공합니다.

## 스크린샷과 데모

[Studio 스크린샷](./docs/research-studio-spec.md#studio-navigation)은 2026-10-24 합성 프로젝트로 Chrome에서 확인한 assistant와 New document 화면입니다. 실제 Zotero 화면·키보드 검증은 별도입니다. 화면을 추가하거나 갱신할 때는 [캡처 안내](./docs/images/README.md)를 따르세요.

## 상태

Paper Pilot는 현재 활발히 개발 중입니다.

이미 갖춰진 부분:

- 핵심 로직에 대한 자동화 테스트
- Zotero 애드온 프로덕션 빌드 생성
- 채팅, 논문 도구, 추천, 하이라이트용 리더 패널 워크플로우

아직 완전한 프로덕션 준비 상태라고 보기 전에 필요한 부분:

- 실제 Zotero 7-11 런타임에서의 엔드투엔드 수동 QA
- 실제 사용자 환경 전반에 대한 설치/환경 검증 확대

현재 런타임 체크리스트는 [`docs/manual-qa.md`](./docs/manual-qa.md)를 참고하세요.

## 플러그인이 하는 일

### 1. 리더 내 AI 채팅

- Zotero 리더/아이템 패널에 AI 패널 추가
- 대화를 현재 논문 단위로 유지
- 논문별로 Codex CLI, Claude Code, Antigravity CLI 전환 지원
- 대화 저장 설정에 따라 같은 PDF 버전의 최근 질문, 고정한 내용, 대화 요약을 후속 질문에 활용
- 현재 논문의 저장된 세션을 다시 열고, 이름 변경하고, 삭제하고, 한 번에 모두 지울 수 있는 **Past sessions** 지원
- **New session**은 현재 세션을 보존한 채 같은 논문에서 비어 있는 새 초안을 시작. 현재 history 설정이 보존하지 않는 Critical Read 또는 Paper Mastery 진행 내용이 있으면 먼저 확인을 요청

### 2. 리더 내 논문 맥락 액션

PDF에서 텍스트를 선택하면 **Explain**, **Translate**, **Ask AI**가 보입니다. **⋯**에서 **Summarize**, **Trace concept**(이 논문에서 처음 찾은 정의와 주요 사용처), **Show evidence**(주장을 뒷받침하거나 제한하는 근거), **Find prior work**를 선택할 수 있습니다.

**Explain**은 용어, 문장, 문단, 수식, 실험 결과의 의미와 논문에서의 역할을 먼저 짧게 설명합니다. 해설 아래 **Follow up**에서 **Simpler**, **Example**, **Math**, **Evidence**, **Draw**, **Trace concept**, **Quiz me**를 선택할 수 있습니다. 새로 선택한 구절이나 작성 중인 질문을 바꾸지 않고 원래 구절에 대해 더 물어볼 수 있습니다. **Math**는 직관, 기호, 확인 가능한 차원과 중간 연산, 수식의 역할을 차례로 설명하고 예시 수치와 논문 결과를 구분하도록 요청합니다. 텍스트 주석은 우클릭해 질문, 요약, 해설을 요청할 수 있습니다.

PDF에서 단어나 짧은 구절을 선택하고 **Naver Dictionary**를 누르면 Zotero의 별도 사전 창에 표제어·발음기호·최대 세 개의 뜻·사전 출처가 표시됩니다. 활용형은 사전의 원형 표제어로 표시할 수 있습니다. 읽던 PDF를 계속 조작할 수 있고, 다른 단어를 조회하면 같은 사전 창이 갱신됩니다. **Esc** 또는 **Close dictionary**로 닫으며, **More on Naver**를 눌렀을 때만 외부 브라우저를 엽니다. 인터넷 연결이 필요하고 선택한 검색어만 전달하며, AI를 실행하거나 Paper Pilot 기록에 결과를 저장하지 않습니다. 사전 버튼은 80자·8단어 이하의 선택 영역에 표시됩니다. 네이버 내부 검색 응답을 사용하므로 형식 변경에 영향을 받을 수 있습니다. 오류와 일치하는 뜻이 없는 상태는 팝업 안에서 알리고 오류 시 다시 시도할 수 있습니다.

그림·표·수식을 설명받으려면 PDF 도구 모음의 **Explain figure, table, or equation**을 누르고 원하는 부분을 드래그하세요. Zotero가 한 번만 영역 선택 도구를 켰다가 이전 도구로 돌아갑니다. 버튼을 다시 누르거나 **Esc**로 취소할 수 있고 2분이 지나면 자동으로 꺼집니다. 이미 만든 영역 주석은 왼쪽 사이드바의 카드나 우클릭 메뉴에서 해설을 열 수 있습니다. 영역 주석은 직접 삭제할 때까지 Zotero에 남습니다.

PDF 옆의 별도 해설 창에서는 수식과 그림을 함께 볼 수 있습니다. **Visible**은 이미지에서 읽은 내용, **Paper**는 논문에 근거한 내용, **Inference**는 AI의 추론을 뜻합니다. 인용문이 원문과 일치한 **Paper** 항목은 쪽수를 눌러 문맥을 확인할 수 있습니다.

**Step by step**, **Example**, **Draw** 중 하나를 누르면 후속 질문 초안이 생깁니다. 필요에 맞게 고친 뒤 **Ask** 버튼이나 Enter를 누르세요. 첫 설명과 최근 문답 최대 3개를 문맥으로 사용합니다. **Regenerate**를 누르거나 다른 영역을 선택하거나 창을 닫으면 창에서 후속 문답이 사라집니다. **Stop**을 누르거나 창을 닫으면 실행 중지를 요청합니다.

해당 논문의 엔진을 읽기 전용 분석 모드로 실행합니다. Codex CLI는 이미지를 첨부로 받고 Claude Code는 작업 폴더에 복사한 이미지를 엽니다. Antigravity CLI에도 복사한 이미지를 읽도록 요청하지만 실제 판독은 아직 검증하지 않았습니다. Zotero에 영역 이미지가 없으면 캡션과 페이지 텍스트만으로 설명하고 그 사실을 알립니다. 첫 설명은 현재 세션에 임시 보관하고 영역 문답은 대화 기록이나 노트에 추가하지 않습니다. 기록 저장을 켜고 작업 폴더 자동 정리를 끄면 폴더에 문답이 남을 수 있습니다. CLI의 기록 보관 설정은 별도로 적용됩니다.

### 3. 논문 워크벤치 도구

리더 패널에는 현재 논문을 위한 구조화된 워크플로우가 포함됩니다.

- **Research brief**
- **Compare**
- **Contributions**
- **Limitations**
- **Follow-ups**
- **Save latest to note**
- **Save for collection**
- **Clear cards**

이 워크플로우는 긴 일반형 채팅 응답보다, 리더 패널에 맞는 짧고 구조화된 결과를 만들도록 설계되어 있습니다.

### 4. 에이전트 주도 검증형 선행연구 탐색

**Find verified prior work**를 누르고 필요할 때만 연구 문제의식을 적습니다. 탐색에는 **Allow web search when needed**를 켠 Codex CLI가 필요합니다. 다른 설정에서는 진입 버튼이 비활성화되고 이유를 표시합니다. 활성 에이전트가 관련 분야, 인접 분야, 1티어 학회, 검색 쿼리를 스스로 판단하므로 사용자가 학회 목록을 고를 필요가 없습니다. 결과는 다음 레인으로 구분됩니다.

- **Verified main-conference papers** — 1티어 학회 main track임을 논문 단위 공식 출처로 높은 신뢰도로 확인한 논문
- **Other peer-reviewed work** — 저널, workshop, Findings, 기타 track 또는 main 여부가 확정되지 않은 출판 논문
- **Frontier / novelty radar** — 최신 동향이나 아이디어 중복 가능성을 빠르게 확인하기 위한 최근 preprint와 submission
- **Publication not verified** — 학술 색인에는 있지만 에이전트가 주장한 출판 여부를 확인하지 못한 논문. 해당 논문이 있을 때만 표시합니다. 학회·저널 이름은 주장일 뿐이라고 표시하며 Zotero에 저장하지 않습니다

검색은 정형화된 학술 소스와 재현 가능한 워크스페이스 아티팩트를 사용하지만, 학회 판단은 폐쇄형 allowlist가 아니라 open-world 방식입니다. ACL, EMNLP, CVPR, NeurIPS, ICLR, ISCA, MICRO, HPCA, ASPLOS, USENIX 계열뿐 아니라 다른 분야의 적절한 학회도 근거에 따라 선택할 수 있습니다. 공식 근거와 공개 리뷰를 열고, review insight를 요청하고, 근거 메타데이터와 함께 컬렉션에 추가하거나 전체 결과를 Zotero note로 저장할 수 있습니다.

### Critical Read

**Critical Read**는 초록·그림·표 훑기, 핵심 연구 질문 찾기, 선행연구 조사, 방법론 평가, 결과만 보고 독립적으로 결론 내리기, 저자 결론과 대조하기, 대안 설명 검토의 7단계를 순서대로 안내합니다. 독립 판단 단계에서는 독자가 먼저 입력해야 하며, 앞 단계를 수정하면 이에 의존하는 뒤 단계와 리포트가 무효화됩니다. 최종 리포트는 독자 관찰, 논문 주장, 에이전트 추론, 외부 탐색 근거를 구분합니다. 3단계의 선행연구 검색에는 웹 검색을 켠 Codex CLI가 필요합니다. 사용할 수 없으면 검색 없이 계속할 수 있고, 리포트에는 선행연구를 검색하지 않았다고 표시됩니다.

### 5. 자동 하이라이트 워크플로우

현재 논문에서 신뢰도 높은 핵심 구절을 추출해 리더 워크플로우에 다시 반영하는 auto-highlight 경로를 포함합니다.

### 6. Paper Mastery (이해도 점검)

리더 패널에는 현재 논문에 대한 다회차 소크라테스식 이해도 점검을 진행하는 **Paper Mastery** 워크플로우가 포함됩니다.

- AI가 논문의 핵심 기여, 방법론, 가정 등에 초점을 맞춘 개방형 질문을 한 번에 하나씩 생성합니다.
- 사용자는 자유 서술로 답변하고, AI는 각 답변을 평가하여 해당 주제를 이해했는지 기록합니다. Ctrl+Enter(macOS에서는 Cmd+Enter)로 제출합니다. 아직 제출하지 않은 답변은 패널이 다시 그려져도 유지됩니다.
- 채점 후에는 다음 질문을 준비하는 동안 내 답변, 피드백, 놓친 주제의 설명이 화면에 남습니다. 준비가 되면 **Next question**을 눌러 계속합니다.
- 후속 질문은 최근 답변에서 헷갈렸던 개념을 다른 조건이나 사례에 적용해 보도록 요청할 수 있습니다. 최종 리포트에서는 이후 답변으로 바로잡은 부분과 여전히 어려운 부분, 다시 확인하지 못한 부분을 구분하도록 AI에 요청합니다.
- 세션을 종료하면 강점, 개선이 필요한 부분, 주요 오개념, 재독 추천을 담은 Markdown 학습 리포트가 생성됩니다.

Mastery 프롬프트는 질문·평가에 엄격한 JSON을 요청합니다. 사용자 답변과 이전 라운드는 신뢰하지 않는 JSON 원본 데이터로 전달합니다. 파서는 필드·길이·범위를 검사하고 문자열·이스케이프를 구분하며, JSON 주변의 코드 펜스도 복구할 수 있습니다.

### 7. CLI 엔진용 로컬 워크스페이스 아티팩트

세 엔진 모두 질문을 받으면 Paper Pilot이 논문별 워크스페이스를 생성합니다. CLI는 답변 전에 이곳에서 논문 맥락을 확인할 수 있습니다.

모든 엔진에서 생성되는 아티팩트:

- `paper.md`
- `paper.json`
- `paper.txt`
- `selection.json`
- `conversation-context.md` (채팅 실행)
- `metadata.json`
- `annotations.json`

모든 엔진은 `CONTEXT_INDEX.md`(파일 읽기 순서 맵)를 추가로 생성합니다. 탐색 실행은 `discovery-request.json`, `discovery-plan.json`, `discovery-candidates.json`, `discovery-evidence.json`도 준비하며, Codex CLI는 `figures/` 디렉터리도 만듭니다.

`paper.md`는 구조화 Markdown 추출 결과이고, `paper.json`은 구조화 PDF 요소와 추출 메타데이터를 담습니다. `paper.txt`는 하위 호환성과 평문 폴백 경로로 유지됩니다.

Java를 사용할 수 없으면 Paper Pilot는 폴백 사실을 `metadata.json`에 기록합니다.

이를 통해 선택한 CLI는 현재 논문, 선택 영역, 최근 대화 맥락에 근거해 답변할 수 있습니다.

## 기능 개요

| 영역           | 현재 지원                                                       |
| -------------- | --------------------------------------------------------------- |
| 리더 채팅      | Zotero Reader 내부의 논문 단위 AI 채팅                          |
| 엔진           | Codex CLI, Claude Code, Antigravity CLI                         |
| 논문 워크벤치  | Research brief, compare, contributions, limitations, follow-ups |
| 탐색           | 에이전트가 분야/학회를 판단하고 공식 근거로 검증한 세 레인 결과 |
| 비판적 읽기    | 독자 우선 7단계, 의존 단계 무효화, 출처 구분 최종 리포트        |
| 저장           | 최신 결과 note 저장, 컬렉션용 workbench artifact 저장           |
| 맥락 기반 응답 | workspace artifact, retrieval context, 최근 대화 연속성         |
| 하이라이트     | 핵심 구절용 auto-highlight 워크플로우                           |
| 이해도 점검    | Paper Mastery 다회차 이해도 점검 및 Markdown 학습 리포트        |

## 엔진 모드

리더, Research Workspace, Research Studio 모두 세 가지 CLI를 지원합니다. 실제로 사용할 수 있는 모델은 설치된 CLI와 계정에 따라 달라집니다. Paper Pilot의 웹 검색과 검증형 선행연구 탐색은 Codex CLI에서만 지원합니다.

| 모드              | 적합한 용도                 | 현재 강점                                                                             |
| ----------------- | --------------------------- | ------------------------------------------------------------------------------------- |
| `Codex CLI`       | 워크스페이스 기반 논문 분석 | 로컬 워크스페이스 아티팩트, 재개 가능한 실행, 모델/샌드박스/승인 제어, 선택적 웹 검색 |
| `Claude Code`     | 워크스페이스 기반 논문 Q&A  | 로컬 워크스페이스 아티팩트, 모델/effort/권한 모드 제어, 논문 단위 맥락 유지           |
| `Antigravity CLI` | 워크스페이스 기반 논문 Q&A  | 샌드박스에서 `agy` 실행, 모델에 따라 추론 강도를 포함한 ID 사용                       |

### Codex CLI 모드

- 실행 파일 탐색 및 검증
- 로그인/상태 확인
- 워크스페이스 쓰기 가능 여부 확인
- 기본 모델은 [GPT-6.3 Astra](https://learn.chatgpt.com/docs/models)(`gpt-6.3-astra`), 기본 추론 강도는 `medium`입니다. 이 모델에서 `persistent`를 선택하면 토큰 사용량이 크게 늘어날 수 있습니다. GPT-6.2 Sol·Astra, GPT-6.1 Terra·Sol, GPT-6, GPT-5.6도 계속 선택할 수 있으며 추론 강도는 모델마다 다릅니다.
- sandbox 및 approval 설정
- 선택적 웹 검색 토글
- 현재 논문에 연결된 후속 실행 재개

### Claude Code 모드

Claude Code는 로컬 `claude` CLI의 print 모드로 실행되며 리더 채팅과 워크벤치에서 사용하는 논문 워크스페이스를 읽습니다.

- 설정 가능한 실행 파일 경로
- 기본 별칭은 `sonnet`이며 `opus`, `haiku`, `fable`도 설치된 CLI가 해석합니다. 고정 ID는 `claude-opus-5-6`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-fable-5-2` 등을 제공합니다. [Opus 5.6](https://code.claude.com/docs/en/model-config)은 Claude Code 2.1.354 이상, Fable 5.2는 2.1.321 이상이 필요합니다. 기존 `claude-fable-5-1`, `claude-opus-5`, `claude-sonnet-5`도 선택할 수 있습니다.
- 설정에 직접 입력한 그 밖의 모델 ID(예: `claude-opus-5-5[1m]`, Bedrock/Vertex 모델 ID)는 그대로 CLI에 전달. `Opus 5.5`, `claude-opus-5.5`처럼 직접 입력한 이름은 `claude-opus-5-5`로 정규화되며 `[1m]` 같은 컨텍스트 접미사는 유지
- 선택적 effort 수준(`low`, `medium`, `high`, `xhigh`, `max`, 설정의 **Claude Code default**와 모델 선택기 옆의 **default effort**는 Claude Code CLI 기본값 사용)을 설정과 모델 선택기 옆에서 지정. 엔진 팝오버에서 모델과 effort를 저장하면 팝오버가 닫힘. 설치된 CLI의 `--help`에 `--effort`가 있을 때만 전달
- chat 실행에 적용되는 permission mode 설정
- 논문 단위 후속 대화 맥락 유지
- 현재 논문용 retrieval/context 조합

### Antigravity CLI 모드

1. [Antigravity CLI](https://antigravity.google/docs/cli/reference/)를 설치합니다. 터미널에서 `agy login`(CLI 1.5.28 이상)으로 로그인한 다음 `agy models`로 계정에서 사용 가능한 ID를 확인합니다.
2. Paper Pilot에서 **Antigravity CLI**를 선택하고 필요하면 `agy` 실행 파일 경로를 지정합니다. 기본값은 `gemini-4-neon-high`입니다. 추론 강도 접미사가 있으면 이를 포함한 전체 모델 ID를 사용합니다. 추론 강도 선택기는 따로 없습니다.
3. **Antigravity allowed models**를 비워 두면 내장 목록을 사용합니다. 목록을 직접 지정하려면 ID를 쉼표로 구분해 입력합니다. 내장 목록에는 Gemini 4 Neon·Carbon·Hydrogen, Orchestrator(Neon·Carbon·Argon), Claude Opus 5.5와 Sonnet 5.5가 있습니다.

지원이 종료된 Gemini CLI는 별도 엔진입니다. 이전 기본값 `gemini_cli`는 기존대로 Codex CLI로 전환됩니다. `agy`를 쓰려면 Antigravity CLI를 직접 선택하세요.

## Paper Pilot의 출력 형식 설계

몇몇 리더 패널 워크플로우는 자유형 채팅이 아니라 구조화된 출력을 기대합니다.

현재 프롬프트 표면:

- **Research brief**
- **Agent-led verified research discovery**
- **Public review insight**
- **Critical Read**
- **Paper tools**
- **Paper compare**
- **Auto-highlight**
- **Paper Mastery (이해도 점검)**
- **Workspace/chat prompt assembly**

이 표면 전반에서 Paper Pilot은 가능한 경우 현재 논문의 전체 워크스페이스
콘텐츠를 먼저 사용하도록 프롬프트합니다. 메타데이터와 초록은 방향 잡기 또는
폴백 맥락이며, 초록만으로 답해야 해 신뢰도에 영향이 있으면 그 제한을
드러내도록 요구합니다. 또한 논문이 직접 말하는 내용, 독자에게 유용한 해석,
외부/웹 근거를 구분하고, 가능하면 섹션, 페이지, 그림, 표 근거 위치를 함께
제시하도록 합니다.

정확한 출력 형태와 가드레일은 [`docs/prompt-contracts.md`](./docs/prompt-contracts.md)에서 확인할 수 있습니다.

## 요구 사항

- **Zotero 7, 8, 9, 10, 11**. Zotero 11은 Paper Pilot 1.0.6부터 지원합니다.
- 개발용 **Node.js 22.18+**
- 의존성/빌드용 **npm**
- OpenDataLoader 구조화 PDF 추출을 위한 **Java 11+**; 첨부파일 텍스트 폴백을 사용하면 선택 사항
- 리더와 Research Workspace AI에는 다음 중 하나 이상의 인증된 로컬 CLI:
  - **Codex CLI**
  - **Claude Code**
  - **Antigravity CLI**

리더와 Research Workspace AI에는 인증된 로컬 CLI가 필요합니다. Studio 문서 편집은 CLI 없이 가능하며, Studio AI는 호환 루프백 모델을 대신 사용할 수 있습니다. Java는 구조화 추출에 사용하고, 없으면 첨부파일 텍스트로 폴백합니다.

## 개발 빠른 시작

의존성 설치:

```bash
npm install
```

테스트 실행:

```bash
npm test
```

애드온 빌드:

```bash
npm run build
```

OpenDataLoader 패키징 메모:

- `npm run build`는 xpi 패킹 전에 OpenDataLoader JAR를 `addon/chrome/content/vendor/opendataloader/`로 복사합니다
- 빌드된 add-on은 그 JAR를 포함하지만, 실제 실행에는 로컬 Java 런타임이 필요합니다

`npm start`, `npm run build`, `npm run release`는 [`scripts/prepare-opendataloader.mjs`](./scripts/prepare-opendataloader.mjs)를 통해 OpenDataLoader 런타임 JAR를 애드온에 자동 포함합니다.

로컬 CLI 실행에는 `/bin/zsh`와 표준 프로세스 도구가 있는 Unix 환경이 필요하며,
네이티브 Windows 실행은 지원하지 않습니다. `bash scripts/doctor.sh .`로 로그인 셸의
CLI 경로·버전과 확인 가능한 인증 상태를 점검할 수 있습니다. 두 번째 인자로 Zotero
프로필 경로를 넘기면 추출 런타임 캐시를 번들과 비교합니다. Research Workspace
결과에는 실행 시 고정한 CLI 모델·추론 강도·응답 언어가 기록됩니다. 소스가 바뀌면 결과를 무효화하며,
재개 시에는 소스·문맥 지문·실행 설정이 모두 일치하는 단위만 재사용합니다.
Codex 허용 모델 목록은 선택기와 실제 실행에 모두 적용됩니다. 비워 두면 내장 목록을 사용하며, 버전과 계열이 포함된 새 GPT 모델 ID도 직접 추가할 수 있습니다. 종전의 전체 기본 목록은 자동 갱신하며 사용자 지정 목록과 지원되는 고정 모델 선택은 유지합니다.

## GitHub 릴리즈 만들기

릴리즈 배포는 태그 기준으로 동작합니다. 패키지 버전과 태그를 항상 일치시켜야 합니다.

1. `main`에서 `package.json`과 `package-lock.json`을 릴리즈 버전으로 올립니다.
2. 그 버전 변경 커밋을 `main`에 머지합니다.
3. 일치하는 태그를 만들고 푸시합니다. 예: `git tag "v<version>" && git push origin "v<version>"`
4. Release 워크플로우는 배포 전에 `scripts/check-release-tag-version.mjs`를 실행합니다. ref 이름이 `v${package.json.version}`과 정확히 일치하지 않으면 즉시 실패합니다.

`workflow_dispatch`를 사용할 때도 같은 릴리즈 태그 ref에서 실행해야 합니다. 브랜치 ref에서는 같은 가드에 의해 실패합니다.

## 빌드 결과물

빌드가 성공하면 `build/` 아래에 Zotero 애드온 패키지가 생성됩니다.

대표 결과물:

- `build/paper-pilot.xpi`
- `build/update.json`
- `build/update-beta.json`

## Zotero에 설치하기

1. `npm run build`로 프로젝트를 빌드합니다.
2. Zotero를 엽니다.
3. 생성된 `.xpi`를 Zotero의 애드온 설치 흐름으로 설치합니다.
4. 필요하면 Zotero를 다시 시작합니다.
5. PDF 첨부파일을 열고 **Paper Pilot** 리더 패널이 나타나는지 확인합니다.
6. 논문 질문을 한 번 실행한 뒤 최신 workspace에 `paper.md`, `paper.json`, `paper.txt`가 함께 생성되는지 확인합니다.
7. `metadata.json`에서 `extractionMethod`가 Java 사용 가능 시 `opendataloader-pdf`, 폴백 시 `zotero-attachment-text`인지 확인합니다.

## 첫 실행 체크리스트

`.xpi` 설치 후 가장 빠르게 플러그인을 확인하는 방법은 다음과 같습니다.

1. 사용할 CLI에 로그인하고 필요하면 Zotero 설정에서 실행 파일 경로를 지정합니다.
2. Zotero Reader에서 PDF 첨부파일을 엽니다.
3. **Paper Pilot** 패널을 엽니다.
4. **Codex CLI**, **Claude Code**, **Antigravity CLI** 중 하나를 선택합니다.
5. 현재 논문에 대해 질문합니다.
6. **Research brief** 또는 **Compare** 같은 구조화된 workbench 액션을 실행해 봅니다.

## 설정 관련 메모

현재 설정 UI는 다음 영역으로 나뉩니다.

- **General**
- **Claude Code**
- **Codex CLI**
- **Antigravity CLI**
- **Workspace** (세 엔진이 함께 쓰는 workspace root와 auto-clean)
- **Retrieval** (chunk size, overlap, top-k는 접힌 **Advanced retrieval** 그룹에 있음)
- **Privacy** (**Session history** 하나로 선택: **Save prompts and responses**, **Save prompts only**, **Do not save session history**)
- **Research Studio** (로컬 컴파일러 경로와 Python 커널 환경)

중요한 현재 사항:

- Paper Pilot의 메뉴와 버튼, 안내 문구는 Zotero 표시 언어와 관계없이 영어로 표시됩니다. Critical Read와 Claim Ledger에도 동일하게 적용됩니다.
- 응답 언어는 **English**, **Korean**, **Chinese**로 정규화됩니다.
- 한국어 답변은 자연스러운 한국어 문장으로 설명하되, 논문이나 질문에 나온 전문 용어는 영어 그대로 유지합니다. 용어의 한국어 표현이 필요하면 명시적으로 요청할 수 있습니다.
- 응답 언어는 새 답변과 생성 결과물, Critical Read 보고서에 적용됩니다. 기존 내용은 원래 언어로 유지됩니다. Studio 학술 원고는 다른 언어를 요청하지 않으면 영어로 작성합니다.
- 런타임 코드는 엔진, retrieval, workspace, privacy 관련 여러 설정을 이미 읽습니다.
- 구조화 PDF 추출은 번들된 OpenDataLoader JAR를 사용하며, Java 또는 런타임 추출이 불가능하면 Zotero `attachmentText`로 폴백합니다.
- 모든 설정 경로에 대한 실제 런타임 QA는 아직 남아 있습니다.

## 일반적인 사용 흐름

1. Zotero Reader에서 PDF를 엽니다.
2. **Paper Pilot** 패널을 엽니다.
3. **Codex CLI**, **Claude Code**, **Antigravity CLI** 중 하나를 선택합니다.
4. 논문에 대해 질문합니다.
5. 필요하면 선택 영역 또는 주석 액션으로 다음 프롬프트를 시작합니다.
6. brief, compare, contributions, follow-ups 같은 구조화된 결과를 위해 workbench 버튼을 사용합니다.
7. 필요하면 유용한 결과를 note 또는 collection-linked artifact로 저장합니다.

## 프로젝트 구조

```text
addon/      Zotero 애드온 매니페스트, 로케일, 설정 UI, 정적 자산
src/        리더 UI, 엔진 연동, 컨텍스트, 도구, 워크플로우용 TypeScript 소스
test/       프롬프트 빌더, 파싱, 저장, 워크플로우 로직에 대한 Node 기반 회귀 테스트
docs/       수동 QA 체크리스트, 프롬프트 계약, 보조 제품 문서
scripts/    빌드/릴리스 CLI, OpenDataLoader 준비, 릴리스 태그 가드, 환경 진단
build/      생성된 애드온 아티팩트
```

주요 소스 영역:

- `src/modules/readerPane.ts` — 메인 리더 패널 UI 및 워크플로우 연결
- `src/modules/codex/` — Codex CLI 실행, 상태, 파싱, 명령 빌드
- `src/modules/claude/` — Claude Code 실행 흐름
- `src/modules/agy/` — Antigravity CLI 실행, 모델 선택, stream-json 입출력 처리
- `src/modules/context/` — 논문 컨텍스트 수집 및 워크스페이스 아티팩트 생성
- `src/modules/researchWorkspace/` — 프로젝트 자료 추가, 근거, 다중 논문 분석과 저장
- `src/modules/studio/` — 프로젝트 문서, assistant, 노트북, 컴파일러, 참고문헌과 묶음 내보내기
- `src/modules/autoHighlight/` — 하이라이트 추출 워크플로우
- `src/modules/paperTools.ts` — 구조화된 contribution/limitation/follow-up 프롬프트
- `src/modules/researchBrief.ts` — 논문별 compact brief 생성
- `src/modules/discovery/` — 에이전트 주도 검색 계획, provider 수집, 근거 검증, 파싱, 순위화
- `src/modules/relatedRecommendations.ts` — 검증형 탐색 실행과 Zotero 컬렉션 연동
- `src/modules/criticalRead/` — 독자 우선 7단계 분석과 리포트 워크플로우
- `src/modules/paperCompare.ts` — 제한된 다중 논문 비교 흐름

## 검증

현재 저장소에는 다음과 같은 핵심 로직에 대한 자동 검증이 포함되어 있습니다.

- 엔진 모드 선택
- Codex 명령 빌드와 셸 동작
- 워크스페이스 아티팩트 생성
- research brief 파싱
- paper tool 파싱
- related-paper recommendation 파싱
- compare 및 artifact 저장 흐름
- auto-highlight 파싱/매칭
- discovery, Critical Read, 세션 지속성, Research Workspace 계약

로컬 검증에 사용한 핵심 명령:

```bash
npm test
npm run build
```

다만 실제 Zotero 내부 런타임 검증은 여전히 필요합니다. [`docs/manual-qa.md`](./docs/manual-qa.md)를 사용하세요.

## 알려진 제한 사항

- 아직 완전한 프로덕션 준비 상태를 주장하지 않습니다.
- [실행 기록](./docs/manual-qa.md)에는 Zotero 7~11의 시작 및 설정 검사와 Zotero 11의 다중 창, 라이브러리 탭, 리더 동작 검증 결과가 있습니다. Zotero 11에서는 테스트용 로컬 CLI를 사용했습니다.

## 로드맵

현재 저장소 상태를 기준으로 한 가까운 우선순위는 다음과 같습니다.

- [`docs/manual-qa.md`](./docs/manual-qa.md)를 기준으로 실제 Zotero 런타임 QA 완료
- [`docs/images/`](./docs/images/README.md) 아래에 스크린샷과 짧은 데모 자산 추가
- 더 다양한 실제 설치/실행 환경에서 검증 확대
- 리더 패널 워크플로우 변화에 맞춰 문서 지속 정리

## 기여하기

기여는 언제든 환영합니다.

설정 방법, 작업 방식, 문서 작성 기준은 [`CONTRIBUTING.md`](./CONTRIBUTING.md)를 참고하세요.

## 라이선스

이 프로젝트는 **AGPL-3.0-or-later** 라이선스를 따릅니다.

## 추가 문서

- [`docs/images/README.md`](./docs/images/README.md)
- [`CONTRIBUTING.md`](./CONTRIBUTING.md)
- [`docs/manual-qa.md`](./docs/manual-qa.md)
- [`docs/architecture.md`](./docs/architecture.md)
- [`docs/prompt-contracts.md`](./docs/prompt-contracts.md)
- [`docs/research-studio-spec.md`](./docs/research-studio-spec.md)
- [`docs/academic-drafting.md`](./docs/academic-drafting.md)
- [`docs/chat-context-evaluation.md`](./docs/chat-context-evaluation.md)
