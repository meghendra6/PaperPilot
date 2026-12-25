// Only group recognized headings. Keep the author's own heading for display.
const groups = {
  Overview:
    /^(?:abstract|summary|introduction|background|motivation|objectives?|purpose|aims?|problem (?:statement|formulation|definition)|초록|요약|서론|연구 배경|(?:연구 )?목적|摘要|引言|背景|目的|概要|抄録|要旨|はじめに)$/iu,
  Methods:
    /^(?:(?:our |proposed )?(?:approach|model|methods?|architecture|framework)|methodology|(?:materials|patients|subjects) (?:and|&) methods|experimental (?:setup|design)|(?:study )?design|(?:연구 |제안 )?방법|(?:研究)?方法)$/iu,
  Results:
    /^(?:experiments?|experimental (?:results|evaluation)|(?:main )?(?:results?|findings)|evaluation|ablation stud(?:y|ies)|실험(?: 결과)?|(?:연구 )?결과|实验|實驗|结果|実験|結果)$/iu,
  Discussion: /^(?:discussion|interpretation|논의|고찰|讨论|討論|考察)$/iu,
  Limitations:
    /^(?:(?:study )?limitations?(?: and future work)?|strengths and limitations|한계(?:점)?|제한점|局限性|侷限性|限制|限界)$/iu,
  Conclusions: /^(?:conclusions?(?: and future work)?|결론|结论|結論)$/iu,
};

export type SectionGroup = keyof typeof groups;
export const sectionGroups = Object.keys(groups) as SectionGroup[];

export function groupsForHeading(title: string): readonly SectionGroup[] {
  if (
    /^(?:(?:main )?results? (?:and|&) discussion|결과 및 (?:논의|고찰)|结果与讨论|結果與討論|結果と考察)$/iu.test(
      title,
    )
  )
    return ["Results", "Discussion"];
  if (/^discussion (?:and|&) conclusions?$/iu.test(title))
    return ["Discussion", "Conclusions"];
  const group = sectionGroups.find((name) => groups[name].test(title));
  return group ? [group] : [];
}
