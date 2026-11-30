// コマンドレジストリ。キーマップ・メニュー・プラグインから共通で呼ぶ入口。
import type { HostAPI } from '../shared/host';

export interface CommandContext {
  /** カーソル下のエリア(なければ null) */
  areaId: string | null;
  args?: Record<string, unknown>;
}

export interface Command {
  id: string;
  /** カーソル下にエリアが必要か */
  needsArea?: boolean;
  /** テキスト入力中(textarea 等)でも実行してよいか */
  whileTyping?: boolean;
  run: (ctx: CommandContext) => void | Promise<void>;
}

const registry = new Map<string, Command>();

export function registerCommand(cmd: Command): void {
  registry.set(cmd.id, cmd);
}

export function getCommand(id: string): Command | undefined {
  return registry.get(id);
}

export function listCommands(): Command[] {
  return [...registry.values()];
}