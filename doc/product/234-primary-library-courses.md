# 234 小学语文、数学、英语资料课

小学语文、数学和英语各覆盖一至六年级上、下册，共 36 册。语文选统编版，数学选人教版。英语三至六年级选人教 PEP 三年级起点，一、二年级选四册人教一年级起点，标为选修。

课程库有 71 个新条目。每册按六节以内的微课分篇，篇内按教材单元顺序编排。六下英语的五个教材单元与复习活动合用一个条目。既有档案里的四上数学三门试点仍可从原入口进入。

| 学科 | 教材册数 | 课程条目 | 微课 | 随堂题 |
| --- | ---: | ---: | ---: | ---: |
| 语文 | 12 | 24 | 96 | 192 |
| 数学 | 12 | 24 | 122 | 244 |
| 英语 | 12 | 23 | 94 | 188 |
| 合计 | 36 | 71 | 312 | 624 |

每节课含单元目标、原创讲解和例子、易错点纠正、迁移任务与两道随堂自检。语文按单元授课，课程资料标出 608 项课文、阅读和活动的教材页码。数学将教材目录里的综合实践和总复习编入对应册次。英语用原创对话配合同主题听说任务，课堂页面沿用现有朗读能力。

课时引用给出教材版本、印刷页和 PDF 页。版权页有明确出版版次的册次显示该版次，其余按出版社、系列、册次及原件 SHA-256 定位。扫描版的一下、二下英语按目录和原页确认。 [原件与页段记录](../../resources/curriculum/primary-library/sources.json)

四上试点已核的 29 条练习参照继续出现在对应单元资料。其余从试卷索引找到的 51 条用作待审选题线索。随堂自检用于课堂反馈。 [四上试点证据](primary-school/grade4-math-pilot.md)

## 在 Web 选课

登录原四年级试点所用学习档案，在「课程 → 全部」切换语文、数学或英语。可用「三年级语文下册」「四年级数学上册」「六年级英语上册」等完整册名搜索。不同册次的课程标题对应它们的教材年级，学习档案仍使用该学习者本人的年级。

[语文课程](https://study-agent.iepose.cn/studio?view=courses&subject=chinese) · [数学课程](https://study-agent.iepose.cn/studio?view=courses&subject=math) · [英语课程](https://study-agent.iepose.cn/studio?view=courses&subject=english)

## 复核与接续

- [语文讲练稿](../../resources/curriculum/primary-library/chinese.txt)、[数学讲练稿](../../resources/curriculum/primary-library/math.txt)、[英语讲练稿](../../resources/curriculum/primary-library/english.txt)保存人工编排输入。
- [来源核验脚本](../../scripts/assets/verify_primary_library_sources.py)用本机教材原件和试卷索引重建来源记录。校验教材目录、课题和页段，再生成可审阅的候选关联。
- [课程导入脚本](../../scripts/operations/import-primary-library.cjs)使用当前应用的数据契约和课程确认方法。指定精确学习档案，先预览再以事务导入。同一内容重跑会回读原记录。 `--subject` 可选择一科，`--read-back` 核对该范围内已存在的课程。
- [核查回执](../evidence/2026-12-01/primary-library/receipt.json)记录正式库新增、教材来源校验、课堂抽查和真实 Web 列表验证。教材同步的教研映射、教师验收及正式学业测量沿用项目审核流程。
