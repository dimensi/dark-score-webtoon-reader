import hotkeys from 'hotkeys-js';
import type { HotkeyActionId, OS } from './types';

export type ScopeName = 'idle' | 'incoming' | 'active' | 'pip';

export type Combo = string; // Пример: "Alt+M", "Ctrl+Meta+R", "ArrowLeft", "Space"

export type HandlerCtx = unknown;

type PressHotkey = {
  id: HotkeyActionId;
  type: 'press';
  combo: Combo;
  when?: () => boolean;
  handler: (e: KeyboardEvent) => void | Promise<void>;
  preventDefault?: boolean; // по умолчанию true
  repeat?: boolean; // по умолчанию false
};

type HoldHotkey = {
  id: HotkeyActionId;
  type: 'hold';
  combo: Combo;
  when?: () => boolean;
  onStart: (e: KeyboardEvent) => void | Promise<void>; // keydown (первый)
  onEnd: (e: KeyboardEvent) => void | Promise<void>; // keyup
  preventDefault?: boolean; // по умолчанию true
};

export type Hotkey = PressHotkey | HoldHotkey;

export type Scope = {
  name: ScopeName;
  enabled: boolean;
  priority: number; // выше — обрабатывается раньше
  hotkeys: Hotkey[];
};

type BoundHotkey = {
  hotkey: Hotkey;
  scopeName: ScopeName;
  unbind: () => void;
};

export class HotkeyManager {
  private scopes: Scope[] = [];
  private holding = new Set<string>();
  private isMounted = false;
  private activeScopeCount = 0;
  hotkeyMaps: Record<string, Hotkey> = {};
  private boundHotkeys = new Map<string, BoundHotkey>(); // Для хранения привязанных хоткеев

  constructor() {
    this.setupFilter();
  }

  // === Lifecycle ============================================================

  private mount() {
    if (this.isMounted) return;
    this.isMounted = true;
  }

  private unmount() {
    if (!this.isMounted) return;
    this.isMounted = false;
  }

  destroy(): void {
    // Отвязываем все хоткеи
    this.boundHotkeys.forEach((bound) => bound.unbind());
    this.boundHotkeys.clear();
    
    this.scopes = [];
    this.holding.clear();
    this.activeScopeCount = 0;
    this.hotkeyMaps = {};
    this.unmount();
    
    // Очищаем все хоткеи hotkeys-js
    hotkeys.unbind();
  }

  // === Filter setup =========================================================

  private setupFilter() {
    // Фильтруем события для input/textarea/select (разрешаем только с модификаторами)
    hotkeys.filter = (event) => {
      const target = event.target as HTMLElement;
      if (!target) return true;

      const tagName = target.tagName.toLowerCase();
      const isTextEditable = 
        target.isContentEditable || 
        tagName === 'input' || 
        tagName === 'textarea' || 
        tagName === 'select';

      if (isTextEditable) {
        // Разрешаем только комбинации с модификаторами
        const hasMod = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
        return hasMod;
      }

      return true;
    };
  }

  // === Scopes ===============================================================

  addScope(scope: Omit<Scope, 'enabled'> & { enabled?: boolean }): VoidFunction {
    const s: Scope = { enabled: scope.enabled ?? true, ...scope };
    this.scopes = [...this.scopes, s].sort((a, b) => b.priority - a.priority);
    
    if (s.enabled) {
      this.activeScopeCount++;
      if (this.activeScopeCount === 1) this.mount();
    }

    // Регистрируем хоткеи через hotkeys-js
    for (const hotkey of s.hotkeys) {
      this.hotkeyMaps[hotkey.id] = hotkey;
      this.bindHotkey(hotkey, s.name);
    }

    return () => this.removeScope(s.name);
  }

  private bindHotkey(hotkey: Hotkey, scopeName: ScopeName) {
    const hotkeysCombo = this.normalizeCombo(hotkey.combo);
    const unbindKey = `${scopeName}:${hotkey.id}`;

    if (hotkey.type === 'press') {
      // Регистрируем в скоупе 'all', приоритеты обрабатываем сами
      const handler = (event: KeyboardEvent, handler: any) => {
        const kbEvent = event as KeyboardEvent;
        
        // Проверка repeat
        if (kbEvent.repeat && !hotkey.repeat) {
          return;
        }

        // Проверка условия when
        if (hotkey.when && !hotkey.when()) {
          return;
        }

        // Проверяем приоритет скоупов - обрабатываем только если это самый приоритетный матч
        if (!this.shouldHandleInScope(scopeName, hotkey.combo, kbEvent)) {
          return;
        }

        if (hotkey.preventDefault !== false) {
          event.preventDefault();
          event.stopPropagation();
        }

        void hotkey.handler(kbEvent);
      };

      hotkeys(hotkeysCombo, handler);
      
      const unbind = () => hotkeys.unbind(hotkeysCombo);
      this.boundHotkeys.set(unbindKey, { hotkey, scopeName, unbind });
    } else {
      // Для hold нужна отдельная обработка keydown и keyup
      let isHolding = false;

      // keydown handler
      const keydownHandler = (event: KeyboardEvent, handler: any) => {
        const kbEvent = event as KeyboardEvent;
        const comboKey = this.getComboKey(kbEvent);

        if (kbEvent.repeat && isHolding) {
          return;
        }

        if (hotkey.when && !hotkey.when()) {
          return;
        }

        if (!this.shouldHandleInScope(scopeName, hotkey.combo, kbEvent)) {
          return;
        }

        if (!this.holding.has(comboKey)) {
          this.holding.add(comboKey);
          isHolding = true;

          if (hotkey.preventDefault !== false) {
            event.preventDefault();
            event.stopPropagation();
          }

          void hotkey.onStart(kbEvent);
        }
      };

      // keyup handler
      const keyupHandler = (event: KeyboardEvent, handler: any) => {
        const kbEvent = event as KeyboardEvent;
        const comboKey = this.getComboKey(kbEvent);

        if (hotkey.when && !hotkey.when()) {
          return;
        }

        if (!this.shouldHandleInScope(scopeName, hotkey.combo, kbEvent)) {
          return;
        }

        if (this.holding.has(comboKey)) {
          this.holding.delete(comboKey);
          isHolding = false;

          if (hotkey.preventDefault !== false) {
            event.preventDefault();
            event.stopPropagation();
          }

          void hotkey.onEnd(kbEvent);
        }
      };

      hotkeys(hotkeysCombo, { keyup: false }, keydownHandler);
      hotkeys(hotkeysCombo, { keyup: true }, keyupHandler);
      
      const unbind = () => {
        hotkeys.unbind(hotkeysCombo);
      };
      this.boundHotkeys.set(unbindKey, { hotkey, scopeName, unbind });
    }
  }

  private shouldHandleInScope(scopeName: ScopeName, combo: Combo, e: KeyboardEvent): boolean {
    // Получаем активные скоупы по приоритету
    const activeScopes = this.scopes
      .filter((s) => s.enabled)
      .sort((a, b) => b.priority - a.priority);

    // Находим текущий скоуп
    const currentScope = activeScopes.find((s) => s.name === scopeName);
    if (!currentScope) return false;

    // Проверяем, есть ли более приоритетный скоуп с таким же комбо
    for (const scope of activeScopes) {
      if (scope.priority <= currentScope.priority) break; // Дошли до текущего или менее приоритетного
      
      // Проверяем, есть ли в более приоритетном скоупе такой же комбо
      const hasMatchingCombo = scope.hotkeys.some((hk) => {
        // Нормализуем комбо для сравнения
        const normalized1 = this.normalizeCombo(hk.combo);
        const normalized2 = this.normalizeCombo(combo);
        if (normalized1 !== normalized2) return false;
        // Проверяем условие when
        if (hk.when && !hk.when()) return false;
        return true;
      });

      if (hasMatchingCombo) {
        return false; // Более приоритетный скоуп обработает
      }
    }

    return true;
  }

  private getComboKey(e: KeyboardEvent): string {
    const parts: string[] = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.metaKey) parts.push('Meta');
    if (e.shiftKey) parts.push('Shift');
    if (e.altKey) parts.push('Alt');
    
    const MOD_KEYS = new Set(['Control', 'Shift', 'Meta', 'Alt', 'OS', 'AltGraph']);
    if (!MOD_KEYS.has(e.key) && e.key !== 'Unidentified') {
      parts.push(e.key);
    }
    
    return parts.join('+');
  }

  removeScope(name: ScopeName): void {
    const idx = this.scopes.findIndex((x) => x.name === name);
    if (idx === -1) return;
    
    const [removed] = this.scopes.splice(idx, 1);
    if (removed && removed.enabled) {
      this.activeScopeCount = Math.max(0, this.activeScopeCount - 1);
      if (this.activeScopeCount === 0) this.unmount();
    }

    // Отвязываем хоткеи этого скоупа
    if (removed) {
      for (const hotkey of removed.hotkeys) {
        const unbindKey = `${name}:${hotkey.id}`;
        const bound = this.boundHotkeys.get(unbindKey);
        if (bound) {
          bound.unbind();
          this.boundHotkeys.delete(unbindKey);
        }
        delete this.hotkeyMaps[hotkey.id];
      }
    }
  }

  enableScope(name: ScopeName, enabled: boolean): void {
    const s = this.scopes.find((x) => x.name === name);
    if (!s || s.enabled === enabled) return;
    
    s.enabled = enabled;
    this.activeScopeCount += enabled ? 1 : -1;
    
    if (this.activeScopeCount > 0 && !this.isMounted) {
      this.mount();
    }
    if (this.activeScopeCount === 0 && this.isMounted) {
      this.unmount();
    }
  }

  // === Utils ================================================================

  private normalizeCombo(combo: Combo): string {
    // Конвертируем наш формат (Ctrl+M) в формат hotkeys-js (ctrl+m)
    return combo
      .split('+')
      .map((part) => {
        const trimmed = part.trim();
        // Маппинг для совместимости
        switch (trimmed.toLowerCase()) {
          case 'meta':
          case 'cmd':
          case 'command':
            return 'meta';
          case 'ctrl':
          case 'control':
            return 'ctrl';
          case 'shift':
            return 'shift';
          case 'alt':
            return 'alt';
          case 'space':
            return 'space';
          case 'escape':
          case 'esc':
            return 'escape';
          case 'arrowleft':
          case 'left':
            return 'left';
          case 'arrowright':
          case 'right':
            return 'right';
          case 'arrowup':
          case 'up':
            return 'up';
          case 'arrowdown':
          case 'down':
            return 'down';
          default:
            return trimmed.toLowerCase();
        }
      })
      .join('+');
  }

  getHotkey(id: HotkeyActionId): Hotkey | null {
    return this.hotkeyMaps[id] ?? null;
  }

  // OS helper
  getOS(): OS {
    const userAgent = window.navigator.userAgent;
    const platform = window.navigator.platform;
    const macosPlatforms = ['Macintosh', 'MacIntel', 'MacPPC', 'Mac68K'];
    const windowsPlatforms = ['Win32', 'Win64', 'Windows', 'WinCE'];
    const iosPlatforms = ['iPhone', 'iPad', 'iPod'];

    if (macosPlatforms.indexOf(platform) !== -1) {
      return 'macOS';
    } else if (iosPlatforms.indexOf(platform) !== -1) {
      return 'Linux';
    } else if (windowsPlatforms.indexOf(platform) !== -1) {
      return 'Windows';
    } else if (/Android/.test(userAgent)) {
      return 'Linux';
    } else if (/Linux/.test(platform)) {
      return 'Linux';
    }

    return 'Linux';
  }
}

export const hotkeyManager = new HotkeyManager();

