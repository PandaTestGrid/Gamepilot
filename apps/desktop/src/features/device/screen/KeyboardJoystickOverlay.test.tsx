import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useGameProfileStore } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useDeviceStore } from '@/stores/device.store';

import { KeyboardJoystickOverlay } from './KeyboardJoystickOverlay';

const box = { left: 20, top: 40, width: 600, height: 400 };
it('方向移动提供删除和左侧移动半径滑块', () => {
  render(<KeyboardJoystickOverlay box={box} />);
  const overlay = screen.getByTestId('keyboard-joystick-overlay');
  const scale = overlay.style.getPropertyValue('--mapping-control-scale');
  const ringWidth = screen.getByTestId('joystick-ring').style.width;
  fireEvent.change(screen.getByRole('slider', { name: '移动半径' }), { target: { value: '0.2' } });
  expect(profile().joystick.radius).toBe(0.2);
  expect(overlay.style.getPropertyValue('--mapping-control-scale')).toBe(scale);
  expect(screen.getByTestId('joystick-ring').style.width).not.toBe(ringWidth);
  fireEvent.click(screen.getByRole('button', { name: '删除方向移动' }));
  expect(profile().joystick.enabled).toBe(false);
  expect(screen.queryByTestId('joystick-ring')).toBeNull();
});

it('竖屏预览保留可读的普通按键尺寸，不沿用摇杆半径缩放', () => {
  const view = render(<KeyboardJoystickOverlay box={{ ...box, width: 280, height: 600 }} />);
  expect(screen.getByTestId('keyboard-joystick-overlay').style.getPropertyValue('--mapping-control-scale')).toBe('1');
  view.rerender(<KeyboardJoystickOverlay box={{ ...box, width: 140, height: 300 }} />);
  expect(screen.getByTestId('keyboard-joystick-overlay').style.getPropertyValue('--mapping-control-scale')).toBe('0.85');
});

it('键位列表不显示重复的控件用途描述', () => {
  setup();
  expect(screen.queryByText('八方向摇杆')).toBeNull();
  expect(screen.queryByText('鼠标拖动转视角')).toBeNull();
  expect(screen.queryByText('按下 / 抬起')).toBeNull();
});

function setup(): ReturnType<typeof render> {
  const view = render(<KeyboardJoystickOverlay box={box} />);
  fireEvent.click(screen.getByRole('button', { name: '键位属性' }));
  return view;
}
const profile = (): ReturnType<typeof useGameProfileStore.getState>['profiles'][number] =>
  useGameProfileStore.getState().profiles[0]!;

beforeEach(() => {
  window.localStorage.clear();
  useKeyboardMapStore.setState({
    enabled: true,
    editing: true,
    center: { x: 0.2, y: 0.8 },
    radius: 0.1,
    vector: { dx: 0, dy: 0 },
  });
  useGameProfileStore.setState({
    activeId: 'game',
    profiles: [
      {
        id: 'game',
        name: '测试游戏',
        packageName: '',
        note: '',
        joystick: { centerX: 0.2, centerY: 0.8, radius: 0.1 },
        buttons: [{ key: 'j', label: '攻击', x: 0.8, y: 0.7 }],
      },
    ],
  });
});

describe('模拟器式键位编辑器', () => {
  it('只有「按键」一种控件：不再区分点击和长按', () => {
    setup();
    expect(screen.getByRole('button', { name: '按键' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '长按按键' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '单击按键' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mapping-button-0'));
    expect(screen.queryByRole('combobox', { name: '触发方式' })).not.toBeInTheDocument();
  });

  it('双击按钮下方的文字可直接改动作名称', () => {
    setup();
    const label = screen.getByTestId('mapping-button-label-0');
    // 文字必须能接收指针事件，否则双击会穿透到按钮变成改键
    expect(label.style.pointerEvents).toBe('auto');
    fireEvent.doubleClick(label);
    const input = screen.getByTestId('mapping-button-label-input-0');
    fireEvent.change(input, { target: { value: '普攻' } });
    expect(profile().buttons?.[0]?.label).toBe('普攻');
    fireEvent.blur(input);
    expect(screen.getByTestId('mapping-button-label-0')).toHaveTextContent('普攻');
  });

  it('右键菜单可以添加「镜头」控件（鼠标拖动原点）', () => {
    setup();
    fireEvent.contextMenu(screen.getByTestId('keyboard-joystick-overlay'), { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: '镜头' }));
    expect(profile().camera).toBeTruthy();
    expect(screen.getByTestId('mapping-camera')).toBeInTheDocument();
  });

  it('镜头点像其他控件一样：选中才高亮，点摇杆切走', () => {
    setup();
    fireEvent.contextMenu(screen.getByTestId('keyboard-joystick-overlay'), { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: '镜头' }));
    const camera = screen.getByTestId('mapping-camera');
    expect(camera).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(camera);
    expect(camera).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('joystick-ring'));
    expect(camera).toHaveAttribute('aria-pressed', 'false');
  });

  it('双击镜头下方的文字可以改镜头名称', () => {
    setup();
    fireEvent.contextMenu(screen.getByTestId('keyboard-joystick-overlay'), { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: '镜头' }));
    expect(screen.getByTestId('mapping-camera-label')).toHaveTextContent('镜头');
    fireEvent.doubleClick(screen.getByTestId('mapping-camera-label'));
    const input = screen.getByTestId('mapping-camera-label-input');
    fireEvent.change(input, { target: { value: '视角' } });
    expect(profile().camera?.label).toBe('视角');
  });

  it('可以改摇杆的方向键', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: '移动方向键 up' }));
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(profile().joystick.keys?.up).toBe('arrowup');
  });

  it('可以改镜头的方向键', () => {
    setup();
    fireEvent.contextMenu(screen.getByTestId('keyboard-joystick-overlay'), { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: '镜头' }));
    fireEvent.click(screen.getByTestId('mapping-camera'));
    fireEvent.click(screen.getByRole('button', { name: '镜头方向键 up' }));
    fireEvent.keyDown(window, { key: 'i' });
    expect(profile().camera?.keys?.up).toBe('i');
  });

  it('可以给按键指定模型键（模型输出 LB → 这个按键）', () => {
    setup();
    fireEvent.click(screen.getByTestId('mapping-button-0'));
    const select = screen.getByTestId('mapping-button-model-key');
    fireEvent.change(select, { target: { value: 'LB' } });
    expect(profile().buttons?.[0]?.modelKey).toBe('LB');
  });

  it('镜头左侧调灵敏度，圆盘方向键双击后就地改键', () => {
    setup();
    fireEvent.contextMenu(screen.getByTestId('keyboard-joystick-overlay'), { clientX: 100, clientY: 100 });
    fireEvent.click(screen.getByRole('menuitem', { name: '镜头' }));
    fireEvent.click(screen.getByTestId('mapping-camera'));
    expect(screen.getByLabelText('镜头灵敏度')).toHaveValue(100);
    fireEvent.click(screen.getByRole('button', { name: '降低镜头灵敏度' }));
    expect(profile().camera?.sensitivity).toBe(90);
    const direction = screen.getByRole('button', { name: '镜头右方向改键' });
    fireEvent.doubleClick(direction);
    expect(direction).toHaveTextContent('…');
    fireEvent.keyDown(window, { key: 'l' });
    expect(profile().camera?.keys?.right).toBe('l');
    expect(direction).toHaveTextContent('L');
    expect(profile().camera?.sensitivity).toBe(90);
  });

  it('关闭「显示提示」且不在编辑时隐藏覆盖层，透明度作用在根节点', () => {
    useKeyboardMapStore.setState({ editing: false, showHints: false, opacity: 0.5 });
    render(<KeyboardJoystickOverlay box={box} />);
    const overlay = screen.getByTestId('keyboard-joystick-overlay');
    expect(overlay.style.display).toBe('none');
    expect(overlay.style.opacity).toBe('0.5');
  });

  it('AI映射执行时即使手动映射关闭也显示反馈，结束后不保留标记', () => {
    useDeviceStore.setState({ activeId: 'android:ai' });
    useKeyboardMapStore.setState({ enabled: false, editing: false, aiFeedback: null });
    render(<KeyboardJoystickOverlay box={box} />);
    expect(screen.queryByTestId('keyboard-joystick-overlay')).toBeNull();
    act(() =>
      useKeyboardMapStore.getState().setAiFeedback({
        owner: 'ai-test',
        deviceId: 'android:ai',
        profileId: 'game',
        keys: ['j'],
        vector: { dx: 0, dy: -1 },
      }),
    );
    expect(screen.getByTestId('mapping-button-0')).toHaveClass('is-active');
    expect(screen.getByTestId('joystick-ring')).toHaveClass('is-active');
    act(() => useKeyboardMapStore.getState().clearAiFeedback('other-owner'));
    expect(screen.getByTestId('mapping-button-0')).toHaveClass('is-active');
    act(() => useKeyboardMapStore.getState().clearAiFeedback('ai-test'));
    expect(screen.queryByTestId('keyboard-joystick-overlay')).toBeNull();
  });

  it('运行中的动作标记随映射按下状态高亮，释放后恢复', () => {
    useKeyboardMapStore.setState({ editing: false, pressedKeys: [] });
    render(<KeyboardJoystickOverlay box={box} />);
    const marker = screen.getByTestId('mapping-button-0');
    expect(marker).not.toHaveClass('is-active');
    act(() => useKeyboardMapStore.getState().setPressedKeys(['j']));
    expect(marker).toHaveClass('is-active');
    act(() => useKeyboardMapStore.getState().setPressedKeys([]));
    expect(marker).not.toHaveClass('is-active');
  });

  it('默认不占用属性栏，右键菜单在原位置添加事件并捕获按键', () => {
    render(<KeyboardJoystickOverlay box={box} />);
    expect(screen.queryByLabelText('键位编辑器')).toBeNull();
    expect(screen.queryByText('编辑时暂停键盘控制')).toBeNull();
    const overlay = screen.getByTestId('keyboard-joystick-overlay');
    fireEvent.contextMenu(overlay, { clientX: 150, clientY: 100 });
    expect(screen.getByRole('menu', { name: '添加事件' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: '按键' }));
    fireEvent.keyDown(window, { key: 'w' });
    expect(screen.getByRole('alert')).toHaveTextContent('已用于移动');
    fireEvent.keyDown(window, { key: 'f' });
    expect(profile().buttons?.[1]).toMatchObject({ key: 'f', x: 0.25, y: 0.25 });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('右键空白处后即使焦点未移动，Esc 也关闭菜单', () => {
    render(<KeyboardJoystickOverlay box={box} />);
    fireEvent.contextMenu(screen.getByTestId('keyboard-joystick-overlay'), { clientX: 100, clientY: 100 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('事件可从右键菜单拖到画面，取消拖动不会添加控件', () => {
    render(<KeyboardJoystickOverlay box={box} />);
    const overlay = screen.getByTestId('keyboard-joystick-overlay');
    fireEvent.contextMenu(overlay, { clientX: 60, clientY: 40 });
    const event = screen.getByRole('menuitem', { name: '按键' });
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(event, { dataTransfer });
    fireEvent.dragOver(overlay, { dataTransfer });
    const drop = new MouseEvent('drop', { bubbles: true, clientX: 450, clientY: 200 });
    Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer });
    fireEvent(overlay, drop);
    expect(profile().buttons?.[1]).toMatchObject({ x: 0.75, y: 0.5 });
    fireEvent.contextMenu(overlay, { clientX: 60, clientY: 40 });
    const next = screen.getByRole('menuitem', { name: '方向移动' });
    fireEvent.dragStart(next, { dataTransfer });
    fireEvent.dragEnd(next, { dataTransfer });
    fireEvent.drop(overlay, { clientX: 300, clientY: 100, dataTransfer });
    expect(profile().buttons).toHaveLength(2);
  });

  it('显示方案、摇杆和键位列表，选中后编辑动作名称', () => {
    setup();
    expect(screen.getByRole('combobox', { name: '游戏方案' })).toHaveValue('game');
    fireEvent.click(screen.getByTestId('mapping-button-0'));
    fireEvent.change(screen.getByRole('textbox', { name: '动作名称' }), { target: { value: '蓄力攻击' } });
    expect(profile().buttons?.[0]).toMatchObject({ label: '蓄力攻击' });
  });

  it('使用坐标数值精确移动并限制在画面内', () => {
    setup();
    fireEvent.click(screen.getByTestId('mapping-button-0'));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'X 位置 (%)' }), { target: { value: '56.5' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Y 位置 (%)' }), { target: { value: '130' } });
    expect(profile().buttons?.[0]).toMatchObject({ x: 0.565, y: 1 });
  });

  it('拖动以指针位移计算，保留抓取偏移且不会误用页面坐标', () => {
    setup();
    const marker = screen.getByTestId('mapping-button-0');
    fireEvent.pointerDown(marker, { pointerId: 1, button: 0, clientX: 900, clientY: 600 });
    fireEvent.pointerMove(marker, { pointerId: 1, clientX: 840, clientY: 560 });
    fireEvent.pointerUp(marker, { pointerId: 1 });
    expect(profile().buttons?.[0]?.x).toBeCloseTo(0.7);
    expect(profile().buttons?.[0]?.y).toBeCloseTo(0.6);
  });

  it('添加控件后在画面点击放置，并立即捕获键盘', () => {
    setup();
    const overlay = screen.getByTestId('keyboard-joystick-overlay');
    vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({
      x: 300,
      y: 100,
      left: 300,
      top: 100,
      width: 600,
      height: 400,
      right: 900,
      bottom: 500,
      toJSON: () => ({}),
    });
    fireEvent.click(screen.getByRole('button', { name: '按键' }));
    fireEvent.pointerDown(overlay, { button: 0, clientX: 750, clientY: 300 });
    fireEvent.keyDown(window, { key: ' ' });
    expect(profile().buttons?.[1]).toMatchObject({ key: ' ', x: 0.75, y: 0.5 });
  });

  it('不允许占用方向键，重复绑定有可恢复的错误提示', () => {
    useGameProfileStore.getState().update('game', {
      buttons: [...profile().buttons!, { key: 'k', label: '技能', x: 0.5, y: 0.5 }],
    });
    setup();
    fireEvent.click(screen.getByTestId('mapping-button-0'));
    fireEvent.click(screen.getByRole('button', { name: /J.*点击改键/ }));
    fireEvent.keyDown(window, { key: 'w' });
    expect(screen.getByRole('alert')).toHaveTextContent('已用于移动');
    fireEvent.keyDown(window, { key: 'k' });
    expect(screen.getByRole('alert')).toHaveTextContent('已被占用');
    fireEvent.keyDown(window, { key: 'F2' });
    expect(profile().buttons?.[0]?.key).toBe('f2');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('撤销本次修改恢复快照，完成后移除编辑面板', () => {
    setup();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'X 位置 (%)' }), { target: { value: '40' } });
    expect(profile().joystick.centerX).toBe(0.4);
    fireEvent.click(screen.getByRole('button', { name: '撤销本次修改' }));
    expect(profile().joystick.centerX).toBe(0.2);
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(useKeyboardMapStore.getState().editing).toBe(false);
    expect(screen.queryByLabelText('键位编辑器')).not.toBeInTheDocument();
  });

  it('编辑操作不冒泡到设备手势层', () => {
    const pointer = vi.fn();
    const mouse = vi.fn();
    render(
      <div onPointerDown={pointer} onMouseDown={mouse}>
        <KeyboardJoystickOverlay box={box} />
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: '键位属性' }));
    fireEvent.pointerDown(screen.getByTestId('joystick-ring'), { button: 0, pointerId: 1 });
    fireEvent.mouseDown(screen.getByRole('spinbutton', { name: 'X 位置 (%)' }));
    fireEvent.pointerDown(screen.getByTestId('keyboard-joystick-overlay'), { button: 0 });
    expect(pointer).not.toHaveBeenCalled();
    expect(mouse).not.toHaveBeenCalled();
  });

  it('删除按键后回到摇杆属性，关闭映射也退出编辑', () => {
    setup();
    fireEvent.click(screen.getByTestId('mapping-button-0'));
    fireEvent.click(screen.getByRole('button', { name: '删除此按键' }));
    expect(profile().buttons).toHaveLength(0);
    expect(screen.getByText('摇杆属性')).toBeInTheDocument();
    act(() => useKeyboardMapStore.getState().setEnabled(false));
    expect(useKeyboardMapStore.getState().editing).toBe(false);
    expect(screen.queryByTestId('keyboard-joystick-overlay')).not.toBeInTheDocument();
  });

  it('切换方案同步摇杆并重置选中，撤销不串方案', () => {
    useGameProfileStore.setState({
      profiles: [
        ...useGameProfileStore.getState().profiles,
        {
          id: 'other',
          name: '另一游戏',
          packageName: '',
          note: '',
          joystick: { centerX: 0.3, centerY: 0.6, radius: 0.2 },
          buttons: [],
        },
      ],
    });
    setup();
    const marker = screen.getByTestId('mapping-button-0');
    fireEvent.pointerDown(marker, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.change(screen.getByRole('combobox', { name: '游戏方案' }), { target: { value: 'other' } });
    fireEvent.pointerMove(screen.getByTestId('joystick-ring'), { pointerId: 1, clientX: 300, clientY: 200 });
    fireEvent.click(screen.getByRole('button', { name: '键位属性' }));
    expect(screen.getByText('摇杆属性')).toBeInTheDocument();
    expect(useKeyboardMapStore.getState().center).toEqual({ x: 0.3, y: 0.6 });
    fireEvent.click(screen.getByRole('button', { name: '撤销本次修改' }));
    expect(useKeyboardMapStore.getState().center).toEqual({ x: 0.3, y: 0.6 });
  });
});

describe('PC 本机窗口不显示键盘映射遮罩', () => {
  it('kind=windows：enabled=true 也不渲染摇杆 / 按键遮罩', () => {
    useDeviceStore.setState({
      activeId: 'win',
      devices: [{ id: 'win', name: 'Code.exe', uri: 'Windows:///?hwnd=1', kind: 'windows', status: 'connected', resolution: [1920, 1032], fps: 30 }],
    });
    const { container } = render(<KeyboardJoystickOverlay box={box} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('keyboard-joystick-overlay')).toBeNull();
  });

  it('kind=android：照常显示', () => {
    useDeviceStore.setState({
      activeId: 'phone',
      devices: [{ id: 'phone', name: 'Phone', uri: 'Android:///?serial=1', kind: 'android', status: 'connected', resolution: [1080, 1920], fps: 30 }],
    });
    render(<KeyboardJoystickOverlay box={box} />);
    expect(screen.getByTestId('keyboard-joystick-overlay')).toBeInTheDocument();
  });
});