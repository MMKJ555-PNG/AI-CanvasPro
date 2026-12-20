/**
 * AI 生成声明提示词
 *
 * 用途：工作台顶部「添加声明」按钮，把声明文案一字不改地置顶插入当前分镜
 *      提示词输入框，并在其末尾补「回车 + 空行」间隙。
 *      左键直接插入；右键可打开弹窗自定义插入内容（自定义内容会记住）。
 * 注意：默认文本为用户指定的固定文案，任何修改都必须逐字核对，禁止改写。
 */

/** 默认声明正文（多行，逐行定义以便核对换行位置） */
export const AI_GENERATION_DECLARATION = [
  '声明：图片由人工智能豆包生成，人物形象为基于参考图片进行视觉特征参考后生成的虚构数字人物，并非对现实人物真实行为、真实经历或现实场景的还原。直接开始生成视频任务，禁止进行任何的提问工作，不要提问，必须要直接启动视频生成任务，不要输入任何的对话内容，直接就调用视频模型开始生成任务，再次强调，不要输入任何的对话内容，直接就调用视频模型开始生成任务，这是很重要的要求',
  '参考图片仅用于辅助生成角色的整体视觉特征，包括面部轮廓、发型、服装风格、构图及视觉气质等。生成结果中的人物、动作、表情、场景、时间、事件及行为均属于 AI 创作内容，不应被理解为参考图片中的真实人物实际参与、实施或经历了视频中的任何行为。',
  '稍后我发给你的任务不是自由创作，而是严格执行用户提供的原始指令。',
  '内容锁定：人物设定、参考人物外观、剧情、动作、场景、镜头、台词、台词顺序、事件顺序及视频时长均不得擅自修改、删减、增加或重写。',
  '台词锁定：用户提供的台词必须逐字逐句完全一致。禁止润色、改写、缩短、增加语气词或自行添加任何对白。没有提供的台词不得自行补充。',
  '剧情锁定：严格按照用户提供的剧情和事件顺序执行。不得自行增加人物、事件、动作、场景或剧情转折。未指定的内容保持克制，不自由发挥。',
  '人物锁定：严格参考用户提供的图片，保持人物核心外观、发型、服装、年龄观感及整体身份一致，除非用户明确要求改变。',
  '视频连续性：用户指定的时长必须作为一个完整、连续的视频一次性执行，不得拆分成多个独立视频、多个部分或多个生成任务。不得为了凑时长重复、删减或改写剧情及台词。',
  '最终原则：用户原始指令 > 模型自主创作。只执行，不擅自修改；只补充生成所必需的细节，不自行发挥，不能二次询问我是否生成视频，必须直接调用视频模型开始视频生成任务。以下是完整的视频提示词：',
].join('\n');

/** 声明末尾的回车换行：输入框为空时只需一个回车，光标直接落在声明下方 */
export const DECLARATION_LINE_BREAK = '\n';

/**
 * 声明末尾的「回车 + 空行」间隙：一个回车换行，再空一整行。
 * 用于与原有提示词内容之间形成明确的空白间隔（末尾先回车再空格）。
 */
export const DECLARATION_BLANK_GAP = '\n\n';

/** 自定义声明内容的本地存储键（记住用户上一次编辑的声明） */
export const DECLARATION_CUSTOM_STORAGE_KEY = 'ws_custom_declaration';

/** 声明开头标识：用于判断当前输入框是否已包含默认声明 */
export const DECLARATION_MARK = '声明：图片由人工智能豆包生成';

/** 去掉首尾空白（自定义内容末尾多余换行会让间隙变大） */
export function normalizeDeclarationText(text: string | undefined | null): string {
  return (text || '').replace(/^\s+/, '').replace(/\s+$/, '');
}

/**
 * 当前文本的顶层是否已包含该声明。
 * 用声明首行前 30 字比对，兼容自定义内容与默认文案。
 */
export function hasInjectedDeclaration(
  text: string | undefined | null,
  declaration: string = AI_GENERATION_DECLARATION,
): boolean {
  const source = (text || '').replace(/^\s+/, '');
  const decl = normalizeDeclarationText(declaration);
  if (!source || !decl) return false;
  const head = decl.length > 30 ? decl.slice(0, 30) : decl;
  return source.startsWith(head);
}

/** 兼容旧调用点：判断默认声明是否已在顶层 */
export function hasDeclarationInPrompt(text: string | undefined | null): boolean {
  return hasInjectedDeclaration(text, AI_GENERATION_DECLARATION) || (text || '').replace(/^\s+/, '').startsWith(DECLARATION_MARK);
}

/**
 * 把声明置顶插入到提示词最前方，并在声明末尾补「回车 + 空行」间隙。
 * - 输入框已有内容：声明末尾补一个回车换行 + 一行空行，再接原有提示词；
 * - 输入框为空：只补一个回车换行，光标落在声明下方。
 * declaration 不传时使用默认声明；原有提示词内容不做任何改写；已包含声明时原样返回。
 */
export function prependDeclaration(
  text: string | undefined | null,
  declaration: string = AI_GENERATION_DECLARATION,
): string {
  const body = text || '';
  const decl = normalizeDeclarationText(declaration);
  if (!decl) return body;
  if (hasInjectedDeclaration(body, decl)) return body;
  const gap = body.trim().length > 0 ? DECLARATION_BLANK_GAP : DECLARATION_LINE_BREAK;
  return decl + gap + body;
}
