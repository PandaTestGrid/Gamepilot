/** 设置 → 游戏档案：每款游戏一套摇杆位置/包名，启用后键盘映射与 AI joystick 共用。 */
import { Gamepad2, Plus, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { useGameProfileStore, type KeyBinding } from '@/stores/gameProfile.store';

interface FormState {
  readonly name: string;
  readonly packageName: string;
  readonly note: string;
  readonly centerX: string;
  readonly centerY: string;
  readonly radius: string;
  readonly cameraEnabled: boolean;
  readonly cameraLabel: string;
  readonly cameraX: string;
  readonly cameraY: string;
  readonly buttons: readonly KeyBinding[];
}

const EMPTY: FormState = {
  name: '',
  packageName: '',
  note: '',
  centerX: '0.18',
  centerY: '0.8',
  radius: '0.1',
  cameraEnabled: false,
  cameraLabel: '镜头',
  cameraX: '0.75',
  cameraY: '0.5',
  buttons: [],
};

export function GameProfileSettings(): ReactNode {
  const profiles = useGameProfileStore((state) => state.profiles);
  const activeId = useGameProfileStore((state) => state.activeId);
  const add = useGameProfileStore((state) => state.add);
  const update = useGameProfileStore((state) => state.update);
  const remove = useGameProfileStore((state) => state.remove);
  const setActive = useGameProfileStore((state) => state.setActive);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);

  const patch = (key: keyof FormState, value: string): void => setForm((prev) => ({ ...prev, [key]: value }));

  const addButton = (): void =>
    setForm((prev) => ({
      ...prev,
      buttons: [...prev.buttons, { key: 'j', label: '攻击', x: 0.82, y: 0.9 }],
    }));

  const updateButton = (index: number, patch: Partial<KeyBinding>): void =>
    setForm((prev) => ({
      ...prev,
      buttons: prev.buttons.map((button, i) => (i === index ? { ...button, ...patch } : button)),
    }));

  const removeButton = (index: number): void =>
    setForm((prev) => ({ ...prev, buttons: prev.buttons.filter((_, i) => i !== index) }));

  const submit = (): void => {
    const name = form.name.trim();
    if (!name) {
      return;
    }
    const original = profiles.find((profile) => profile.id === editingId);
    const payload = {
      name,
      packageName: form.packageName.trim(),
      note: form.note.trim(),
      joystick: {
        ...original?.joystick,
        centerX: Math.min(1, Math.max(0, Number(form.centerX) || 0.18)),
        centerY: Math.min(1, Math.max(0, Number(form.centerY) || 0.8)),
        radius: Math.min(0.4, Math.max(0.02, Number(form.radius) || 0.1)),
      },
      camera: form.cameraEnabled
        ? {
            ...original?.camera,
            centerX: Math.min(1, Math.max(0, Number(form.cameraX) || 0.75)),
            centerY: Math.min(1, Math.max(0, Number(form.cameraY) || 0.5)),
            label: form.cameraLabel.trim() || undefined,
          }
        : undefined,
      buttons: form.buttons,
    };
    if (editingId) {
      update(editingId, payload);
    } else {
      add(payload);
    }
    setEditingId(null);
    setForm(EMPTY);
  };

  return (
    <div className="space-y-2">
      <p className="text-[10px] leading-snug text-faint">
        每款游戏保存一套摇杆中心/半径和包名；启用后「键盘映射」和 AI 的 joystick_move 都用这套坐标。
      </p>

      <div className="space-y-1">
        {profiles.length === 0 ? <p className="text-[10px] text-faint">还没有档案，下面添加一个。</p> : null}
        {profiles.map((profile) => (
          <div
            key={profile.id}
            data-testid={`game-profile-${profile.id}`}
            className={
              activeId === profile.id
                ? 'flex items-center gap-2 rounded-sm border border-brand/60 bg-brand/5 px-2 py-1.5'
                : 'flex items-center gap-2 rounded-sm border border-line px-2 py-1.5'
            }
          >
            <Gamepad2 className={activeId === profile.id ? 'size-3.5 text-brand' : 'size-3.5 text-dim'} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-badge text-fg">
                {profile.name}
                {activeId === profile.id ? <span className="ml-1 text-[10px] text-brand">当前</span> : null}
              </p>
              <p className="truncate text-[10px] text-faint">
                {profile.packageName || '未填包名'} · 摇杆 {profile.joystick.centerX}/
                {profile.joystick.centerY} · 半径 {profile.joystick.radius}
                {profile.camera ? ` · 镜头「${profile.camera.label || '镜头'}」` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActive(profile.id)}
              className="rounded-sm border border-line px-1 text-[10px] text-dim hover:border-brand/50 hover:text-fg"
            >
              启用
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingId(profile.id);
                setForm({
                  name: profile.name,
                  packageName: profile.packageName,
                  note: profile.note,
                  centerX: String(profile.joystick.centerX),
                  centerY: String(profile.joystick.centerY),
                  radius: String(profile.joystick.radius),
                  cameraEnabled: Boolean(profile.camera),
                  cameraX: String(profile.camera?.centerX ?? 0.75),
                  cameraY: String(profile.camera?.centerY ?? 0.5),
                  cameraLabel: profile.camera?.label ?? '镜头',
                  buttons: profile.buttons ?? [],
                });
              }}
              className="rounded-sm border border-line px-1 text-[10px] text-dim hover:text-fg"
            >
              编辑
            </button>
            <button
              type="button"
              aria-label={`删除档案 ${profile.name}`}
              onClick={() => remove(profile.id)}
              className="flex size-5 items-center justify-center rounded-sm text-faint hover:text-failed"
            >
              <Trash2 className="size-3" />
            </button>
          </div>
        ))}
      </div>

      <div className="space-y-1.5 rounded-sm border border-line p-2">
        <p className="text-badge font-medium text-fg">{editingId ? '编辑档案' : '添加档案'}</p>
        <input
          data-testid="game-profile-name"
          value={form.name}
          onChange={(event) => patch('name', event.target.value)}
          placeholder="游戏名（如：王者荣耀）"
          className="h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg placeholder:text-faint focus:border-brand focus:outline-none"
        />
        <input
          data-testid="game-profile-package"
          value={form.packageName}
          onChange={(event) => patch('packageName', event.target.value)}
          placeholder="包名（可选，如 com.tencent.tmgp.sgame）"
          className="h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg placeholder:text-faint focus:border-brand focus:outline-none"
        />
        <div className="grid grid-cols-3 gap-1">
          <label className="text-[10px] text-faint">
            摇杆 X
            <input
              data-testid="game-profile-center-x"
              value={form.centerX}
              onChange={(event) => patch('centerX', event.target.value)}
              className="mt-0.5 h-6 w-full rounded-sm border border-line bg-canvas px-1 text-badge text-fg focus:border-brand focus:outline-none"
            />
          </label>
          <label className="text-[10px] text-faint">
            摇杆 Y
            <input
              data-testid="game-profile-center-y"
              value={form.centerY}
              onChange={(event) => patch('centerY', event.target.value)}
              className="mt-0.5 h-6 w-full rounded-sm border border-line bg-canvas px-1 text-badge text-fg focus:border-brand focus:outline-none"
            />
          </label>
          <label className="text-[10px] text-faint">
            半径
            <input
              data-testid="game-profile-radius"
              value={form.radius}
              onChange={(event) => patch('radius', event.target.value)}
              className="mt-0.5 h-6 w-full rounded-sm border border-line bg-canvas px-1 text-badge text-fg focus:border-brand focus:outline-none"
            />
          </label>
        </div>
        <div className="space-y-1">
          <label className="flex items-center gap-1.5 text-[10px] text-dim">
            <input
              data-testid="game-profile-camera-enabled"
              type="checkbox"
              checked={form.cameraEnabled}
              onChange={(event) => setForm((prev) => ({ ...prev, cameraEnabled: event.target.checked }))}
              className="size-3 accent-[var(--brand,#4c8dff)]"
            />
            镜头（鼠标旋转）
          </label>
          {form.cameraEnabled ? (
            <div className="space-y-1">
              <label className="text-[10px] text-faint">
                镜头名称
                <input
                  data-testid="game-profile-camera-label"
                  value={form.cameraLabel}
                  onChange={(event) => patch('cameraLabel', event.target.value)}
                  className="mt-0.5 h-6 w-full rounded-sm border border-line bg-canvas px-1 text-badge text-fg focus:border-brand focus:outline-none"
                />
              </label>
              <div className="grid grid-cols-2 gap-1">
                <label className="text-[10px] text-faint">
                  镜头 X
                  <input
                    data-testid="game-profile-camera-x"
                    value={form.cameraX}
                    onChange={(event) => patch('cameraX', event.target.value)}
                    className="mt-0.5 h-6 w-full rounded-sm border border-line bg-canvas px-1 text-badge text-fg focus:border-brand focus:outline-none"
                  />
                </label>
                <label className="text-[10px] text-faint">
                  镜头 Y
                  <input
                    data-testid="game-profile-camera-y"
                    value={form.cameraY}
                    onChange={(event) => patch('cameraY', event.target.value)}
                    className="mt-0.5 h-6 w-full rounded-sm border border-line bg-canvas px-1 text-badge text-fg focus:border-brand focus:outline-none"
                  />
                </label>
              </div>
            </div>
          ) : null}
        </div>
        <div className="space-y-1">
          <div className="flex items-center gap-1">
            <p className="text-[10px] text-faint">按键映射（键盘按键 → 屏幕位置）</p>
            <span className="flex-1" />
            <button
              type="button"
              data-testid="game-profile-add-button"
              onClick={addButton}
              className="rounded-sm border border-line px-1 text-[10px] text-dim hover:text-fg"
            >
              + 添加
            </button>
          </div>
          {form.buttons.length === 0 ? (
            <p className="text-[10px] text-faint">还没有按键绑定；点「+ 添加」后填 J / 攻击 / 坐标。</p>
          ) : null}
          {form.buttons.map((button, index) => (
            <div key={index} className="grid grid-cols-[3rem_1fr_3rem_3rem_4rem_auto] gap-1">
              <input
                value={button.key}
                maxLength={1}
                onChange={(event) => updateButton(index, { key: event.target.value })}
                placeholder="键"
                className="h-6 rounded-sm border border-line bg-canvas px-1 text-center text-badge text-fg focus:border-brand focus:outline-none"
              />
              <input
                value={button.label}
                onChange={(event) => updateButton(index, { label: event.target.value })}
                placeholder="名称（攻击）"
                className="h-6 min-w-0 rounded-sm border border-line bg-canvas px-1 text-badge text-fg focus:border-brand focus:outline-none"
              />
              <input
                value={button.x}
                onChange={(event) => updateButton(index, { x: Number(event.target.value) || 0 })}
                title="X（0~1）"
                className="h-6 rounded-sm border border-line bg-canvas px-1 text-center text-badge text-fg focus:border-brand focus:outline-none"
              />
              <input
                value={button.y}
                onChange={(event) => updateButton(index, { y: Number(event.target.value) || 0 })}
                title="Y（0~1）"
                className="h-6 rounded-sm border border-line bg-canvas px-1 text-center text-badge text-fg focus:border-brand focus:outline-none"
              />
              <button
                type="button"
                aria-label={`删除按键 ${button.key}`}
                onClick={() => removeButton(index)}
                className="px-1 text-[10px] text-faint hover:text-failed"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
        <input
          value={form.note}
          onChange={(event) => patch('note', event.target.value)}
          placeholder="备注（可选）"
          className="h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg placeholder:text-faint focus:border-brand focus:outline-none"
        />
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="game-profile-save"
            onClick={submit}
            className="flex items-center gap-1 rounded-sm bg-brand px-2 py-1 text-[10px] text-[#0b0d12] hover:opacity-90"
          >
            <Plus className="size-3" />
            {editingId ? '保存' : '添加并启用'}
          </button>
          {editingId ? (
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setForm(EMPTY);
              }}
              className="rounded-sm border border-line px-2 py-1 text-[10px] text-dim hover:text-fg"
            >
              取消
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
