import { readChatCompletion } from './chatCompletion';
import { findSceneArray, normalizeSceneObject, stripJsonNoise, type NormalizedScriptScene } from './aiJsonParser';

export class ScriptFormatError extends Error {}

export function validateScript(content: string, dialogueOnly: boolean): NormalizedScriptScene[] {
  const body = stripJsonNoise(content);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new ScriptFormatError('分镜 JSON 不完整或格式有误，请核对原始返回');
  }
  const list = findSceneArray(parsed);
  if (!list?.length) throw new ScriptFormatError('没有找到分镜数组');
  return list.map((item, i) => {
    const scene = normalizeSceneObject(item, i, true);
    if (!scene || typeof item !== 'object') {
      throw new ScriptFormatError('第 ' + (i + 1) + ' 镜缺少有效场景描述');
    }
    if (dialogueOnly && scene.narration) throw new ScriptFormatError('纯对话模式中出现了旁白，请检查模板或切换模式');
    return { ...scene, order: i + 1 };
  });
}

// Only completed top-level objects become preview cards. Final acceptance always validates the entire response.
export function createScenePreview() {
  let start = -1, depth = 0, offset = 0;
  let quoted = false, escaped = false;
  const scenes: NormalizedScriptScene[] = [];
  return (full: string) => {
    for (; offset < full.length; offset++) {
      const ch = full[offset];
      if (escaped) { escaped = false; continue; }
      if (quoted && ch === '\\') { escaped = true; continue; }
      if (ch === '"') quoted = !quoted;
      if (quoted) continue;
      if (ch === '{' && depth++ === 0) start = offset;
      if (ch === '}' && depth > 0 && --depth === 0) {
        try {
          const scene = normalizeSceneObject(JSON.parse(full.slice(start, offset + 1)), scenes.length);
          if (scene) scenes.push(scene);
        } catch { /* final validation handles invalid objects */ }
      }
    }
    return scenes.slice();
  };
}

export async function readScriptResponse(response: Response, onChunk?: (text: string) => void, signal?: AbortSignal) {
  return readChatCompletion(response, { onChunk, signal });
}
