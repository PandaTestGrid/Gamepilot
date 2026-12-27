/**
 * AI 工具定义（OpenAI function calling schema）。
 *
 * 纯数据 + 类型：不 import 任何 store / rpc，方便单独演进 schema。
 */
import type { PluginResultCard } from './plugin-interaction';

export interface ToolCall {
  readonly id: string;
  readonly type: 'function';
  readonly function: { readonly name: string; readonly arguments: string };
}

export interface ToolOutcome {
  /** 回给模型的文本结果 */
  readonly content: string;
  /** 对话里展示的一张卡片 */
  readonly label: string;
  readonly detail?: string;
  /** 截图 data URL（展示在对话里，同时作为多模态输入发给模型） */
  readonly image?: string;
  /** 当前子任务（例如「战斗：观察防守/攻击」），会显示在会话里 */
  readonly subtask?: string;
  readonly plugin?: PluginResultCard;
  /** touch_screen 的 down/move 跨工具持锁，up 后才释放。 */
  readonly touchHeld?: boolean;
}

const jsonSchema = (
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

export const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'set_scene',
      description:
        '声明当前操作场景：2d（固定视角/点按寻路）或 3d（自由视角/摇杆持续移动）。开始操作前先截图判断再调用；之后技能只按对应场景加载。',
      parameters: jsonSchema(
        {
          scene: { type: 'string', enum: ['2d', '3d'] },
          reason: { type: 'string' },
        },
        ['scene'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'configure_keyboard_mapping',
      description:
        '根据截图识别的按钮创建/更新当前游戏键位。坐标归一化0..1；WASD/方向键保留摇杆。默认按key合并且保留未提供的键位；replace=true才替换全部动作，removeKeys删除指定键。持久修改需完全权限，不会发送设备事件。先截图确认位置，再配置，再用keyboard_control验证。',
      parameters: jsonSchema({
        name: { type: 'string', description: '可选方案名称；省略使用当前方案' },
        buttons: {
          type: 'array',
          maxItems: 50,
          items: jsonSchema(
            {
              key: { type: 'string' },
              label: { type: 'string' },
              x: { type: 'number', minimum: 0, maximum: 1 },
              y: { type: 'number', minimum: 0, maximum: 1 },
            },
            ['key', 'label', 'x', 'y'],
          ),
        },
        removeKeys: { type: 'array', items: { type: 'string' } },
        replace: { type: 'boolean' },
        joystick: jsonSchema(
          {
            centerX: { type: 'number', minimum: 0, maximum: 1 },
            centerY: { type: 'number', minimum: 0, maximum: 1 },
            radius: { type: 'number', minimum: 0.02, maximum: 0.4 },
            enabled: { type: 'boolean', description: 'false 移除方向控制；重新添加时设为 true' },
          },
          ['centerX', 'centerY', 'radius'],
        ),
        enabled: { type: 'boolean', description: '是否开启用户实体键盘映射；AI执行映射不要求开启' },
      }),
    },
  },
  {
    type: 'function',
    function: {
      name: 'keyboard_control',
      description:
        '发送任意按键 down/up 事件序列。Windows 仅用 native：key 支持 KeyA、Digit1、F1、ArrowUp、Enter、Escape、Win 等名称，keycode 支持 Windows 虚拟键码；events 按 atMs 非递减排列，可自由组合按住多键。Android native 发送物理键盘事件，mapped 按当前游戏方案翻译为多点触屏。单次最多10秒/100事件，结束或取消自动释放，不能跨调用持续按住。',
      parameters: jsonSchema(
        {
          mode: {
            type: 'string',
            enum: ['mapped', 'native'],
            description: 'Windows 仅支持 native；Android 可用 mapped 或 native',
          },
          events: {
            type: 'array',
            minItems: 1,
            maxItems: 100,
            items: jsonSchema(
              {
                atMs: { type: 'integer', minimum: 0, maximum: 10000 },
                phase: { type: 'string', enum: ['down', 'up'] },
                key: {
                  type: 'string',
                  description:
                    'mapped: W/A/S/D/方向键或已绑定动作键；native: 字母数字、Enter、Backspace/Delete、Tab、Escape、Home/End、方向键、Ctrl、Shift、Alt、F1..12或物理code',
                },
                keycode: {
                  type: 'integer',
                  minimum: 0,
                  maximum: 2147483647,
                  description: '仅native可用，与key二选一',
                },
              },
              ['atMs', 'phase'],
            ),
          },
        },
        ['mode', 'events'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_subtask',
      description:
        '声明/切换当前子任务（例如「战斗：看画面判断该防守还是攻击」）。复杂或动态任务先用它，再按子任务持续截图/操作，直到完成。',
      parameters: jsonSchema(
        {
          title: { type: 'string' },
          note: { type: 'string' },
        },
        ['title'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'capture_screen',
      description: '截取当前设备画面。需要看屏幕内容（找按钮、看报错、选模板区域）时先调用它。',
      parameters: jsonSchema({}),
    },
  },
  {
    type: 'function',
    function: {
      name: 'analyze_screen',
      description:
        '结构化分析当前画面：截图 + 识别器命中；Windows 还返回 UIA 控件表（role/name/id/归一化中心坐标），点击前优先用它定位。',
      parameters: jsonSchema({}),
    },
  },
  {
    type: 'function',
    function: {
      name: 'joystick_move',
      description:
        '推住虚拟摇杆移动：direction 支持 up/down/left/right 与 up_right/up_left/down_right/down_left（或 w/a/s/d），strength 0~1，durationMs 持续多久后自动松开。',
      parameters: jsonSchema(
        {
          direction: { type: 'string' },
          strength: { type: 'number' },
          durationMs: { type: 'number' },
        },
        ['direction'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'move_start',
      description:
        '3D 持续移动：把摇杆推到指定角度（0=正前，顺时针 0..360；strength 0.1~1）并保持按住。必须与 move_stop 配对；按住期间不要调用其他设备工具，边走边打改用 keyboard_control 事件表。',
      parameters: jsonSchema({ angle: { type: 'number' }, strength: { type: 'number' } }, ['angle']),
    },
  },
  {
    type: 'function',
    function: {
      name: 'move_update',
      description: '保持按住时改移动角度/力度（不松手转向）；需要先 move_start。',
      parameters: jsonSchema({ angle: { type: 'number' }, strength: { type: 'number' } }),
    },
  },
  {
    type: 'function',
    function: {
      name: 'move_stop',
      description: '松开持续移动的手指；move_start 之后必须调用。没有进行中的移动时直接返回成功。',
      parameters: jsonSchema({}),
    },
  },
  {
    type: 'function',
    function: {
      name: 'move_for',
      description:
        '定量移动：按住摇杆到指定角度/力度，持续 durationMs（≤10000）后自动松开。适合走一段路；走完要截图核对位移。',
      parameters: jsonSchema(
        { angle: { type: 'number' }, strength: { type: 'number' }, durationMs: { type: 'number' } },
        ['angle', 'durationMs'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'turn_camera',
      description:
        '3D 转视角：从 startX/startY（默认 0.72/0.5）按 (dx,dy) 拖动屏幕（归一化，小步 0.05~0.3），默认 300ms。方向与灵敏度因游戏而异：先小步试，截图确认后记住方向。',
      parameters: jsonSchema({
        dx: { type: 'number' },
        dy: { type: 'number' },
        startX: { type: 'number' },
        startY: { type: 'number' },
        durationMs: { type: 'number' },
      }),
    },
  },
  {
    type: 'function',
    function: {
      name: 'detect_stuck',
      description: '卡死检测：间隔 waitMs 截两帧，画面完全不变时判定卡住（不进步/弹窗卡住）。',
      parameters: jsonSchema({ waitMs: { type: 'number' } }),
    },
  },
  {
    type: 'function',
    function: {
      name: 'tap_and_verify',
      description: '点击后验证：截屏→点击→等待→再截屏，返回画面是否变化；Windows 可传 button=right 打开右键菜单。',
      parameters: jsonSchema({
        x: { type: 'number' },
        y: { type: 'number' },
        waitMs: { type: 'number' },
        button: { type: 'string', enum: ['left', 'right'] },
      }, ['x', 'y']),
    },
  },
  {
    type: 'function',
    function: {
      name: 'recover_game',
      description: '失败恢复：停掉当前运行 → 按返回/主页 → 等一会儿 → 可选重启当前工作流，返回恢复后的画面。',
      parameters: jsonSchema({
        preset: { type: 'string', enum: ['back', 'home', 'restart_run'] },
        waitMs: { type: 'number' },
      }),
    },
  },
  {
    type: 'function',
    function: {
      name: 'touch_screen',
      description: '底层触控：phase=down/move/up，坐标归一化 0~1。持续按住、拖拽时用；down 后必须配对 up。',
      parameters: jsonSchema(
        {
          phase: { type: 'string', enum: ['down', 'move', 'up'] },
          x: { type: 'number' },
          y: { type: 'number' },
        },
        ['phase', 'x', 'y'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_background_task',
      description:
        '在引擎里跑后台动作任务（关掉会话也继续）：actions 支持 tap/swipe/key/touch/joystick/wait，可循环 repeat 次、每次间隔 intervalMs，随时可停。适合挂机/刷本/连续操作。',
      parameters: jsonSchema(
        {
          name: { type: 'string' },
          actions: { type: 'array', items: { type: 'object' } },
          repeat: { type: 'number' },
          intervalMs: { type: 'number' },
          maxDurationMs: { type: 'number' },
        },
        ['actions'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'stop_background_task',
      description: '停止后台动作任务：不给 taskId 就停当前设备上正在跑的任务。',
      parameters: jsonSchema({ taskId: { type: 'string' } }),
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_game_profile',
      description:
        '读取当前启用的游戏档案（包名/摇杆/全部动作按键坐标与tap/hold模式）；没有就返回空。配置或执行映射前先读取。',
      parameters: jsonSchema({}),
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_game_profile',
      description:
        '新增或更新游戏档案并启用：不同游戏摇杆位置不同，保存后键盘映射和 joystick_move 都用这套坐标。',
      parameters: jsonSchema(
        {
          name: { type: 'string' },
          packageName: { type: 'string' },
          centerX: { type: 'number' },
          centerY: { type: 'number' },
          radius: { type: 'number' },
          note: { type: 'string' },
        },
        ['name'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'use_game_profile',
      description: '按名字启用已保存的游戏档案。',
      parameters: jsonSchema({ name: { type: 'string' } }, ['name']),
    },
  },
  {
    type: 'function',
    function: {
      name: 'remember',
      description: '记住游戏相关的长期信息（按钮位置、路线、BOSS 机制、失败原因），下次会话还能 recall。',
      parameters: jsonSchema({ key: { type: 'string' }, value: { type: 'string' } }, ['key', 'value']),
    },
  },
  {
    type: 'function',
    function: {
      name: 'recall',
      description: '按关键词查长期记忆；不给 query 返回全部。',
      parameters: jsonSchema({ query: { type: 'string' } }),
    },
  },
  {
    type: 'function',
    function: {
      name: 'evaluate_workflow',
      description:
        '回归评测：把当前工作流快环连续跑 N 次（1~5），统计成功率/耗时/失败步骤，并保存到评测记录。',
      parameters: jsonSchema({ runs: { type: 'number' }, timeoutMs: { type: 'number' } }),
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_evaluations',
      description: '读取最近的评测记录（成功率/平均耗时），用于改流程前后对比。',
      parameters: jsonSchema({}),
    },
  },
  {
    type: 'function',
    function: {
      name: 'replay_last_run',
      description: '按当前工作流重新跑一次（回放最近配置），用于复现问题或重新执行。',
      parameters: jsonSchema({}),
    },
  },
  {
    type: 'function',
    function: {
      name: 'start_workflow_run',
      description:
        '启动当前工作流的快环执行（引擎按识别器/步骤实时跑，不等 LLM）。慢环由你用 analyze_screen/read_run_status 监督，出问题可 stop 后改工作流再启动。',
      parameters: jsonSchema({ stepId: { type: 'string' } }),
    },
  },
  {
    type: 'function',
    function: {
      name: 'stop_workflow_run',
      description: '停止当前设备上所有正在运行的快环工作流（包括定时/自动触发在跑的）。',
      parameters: jsonSchema({}),
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_run_status',
      description: '读取快环运行状态：是否在跑 + 最近运行的步骤/失败原因/识别分数，用于慢环监督。',
      parameters: jsonSchema({}),
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_workflow',
      description: '读取当前工作流的步骤链（flow.steps）与识别器/模板列表。',
      parameters: jsonSchema({}),
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_workflow',
      description:
        '用完整步骤数组覆盖当前工作流的 flow.steps（第一步必须是触发器）。画布会实时刷新。参数格式与 graph.save 的 flow 一致。',
      parameters: jsonSchema(
        {
          steps: { type: 'array', items: { type: 'object' }, description: '完整 flow.steps 数组' },
        },
        ['steps'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_workflow',
      description: '在**当前工作区**里新建一个工作流并切过去；只允许当前工作区。',
      parameters: jsonSchema({ name: { type: 'string' } }, ['name']),
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_template',
      description: '从当前画面按归一化矩形 [x,y,w,h] 录制一个图像模板（识别器）。用于后续图像点击/等待。',
      parameters: jsonSchema(
        {
          label: { type: 'string' },
          rect: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 },
          search: { type: 'string', enum: ['region', 'full'] },
        },
        ['label', 'rect'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'tap_screen',
      description: '在当前设备画面上点一下（归一化坐标 0~1）；Windows 可传 button=right 右键点击。',
      parameters: jsonSchema({
        x: { type: 'number' },
        y: { type: 'number' },
        button: { type: 'string', enum: ['left', 'right'] },
      }, ['x', 'y']),
    },
  },
  {
    type: 'function',
    function: {
      name: 'swipe_screen',
      description: '在当前设备画面上滑动（归一化坐标 0~1）。',
      parameters: jsonSchema(
        {
          fromX: { type: 'number' },
          fromY: { type: 'number' },
          toX: { type: 'number' },
          toY: { type: 'number' },
          durationMs: { type: 'number' },
        },
        ['fromX', 'fromY', 'toX', 'toY'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'type_text',
      description:
        '向当前已聚焦的输入框输入文字，支持中文。先用 analyze_screen 找到输入框并点击聚焦；它不会自动发送消息。',
      parameters: jsonSchema(
        { text: { type: 'string', description: '要输入到当前焦点控件的完整文字' } },
        ['text'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'press_key',
      description:
        '给当前设备发送一个按键。Windows 支持单键和组合键（例如 ctrl+shift+n、win+e、win+r、ctrl+c、alt+f4），也支持 enter、tab、escape、backspace、delete、方向键、字母数字、符号键等；Android 支持 back/home/recents/enter/delete，backspace 会自动映射为 delete。',
      parameters: jsonSchema({ key: { type: 'string' } }, ['key']),
    },
  },
] as const;
