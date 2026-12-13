# 导航配置与感知底座 v2

## 范围与原则

本轮不提供角色移动执行。保留地图采集/拼接、地图处理、路点和A*；替换工作区的轮廓猜角入口。目标数量、形状和前向由用户标注，不自动假定玩家在中心或目标是三角形。延续现有扁平暗色工具工作台，不重做应用视觉。

## 领域与契约

每张地图关联一份独立版本化感知资料 `perception.json`；不把样本写进地图主JSON。旧地图原图/路点/配置保持不变，旧facing不转换为有效样本。资料不存在时为未标注，不自动启用旧算法。

`Profile = {version:1, revision:number, mapId, roi:[x,y,w,h]|null, activeTargetId:string|null, targets:Target[]}`。
`Target = {id,name,samples:Sample[]}`，每个目标允许多个外观/方向样本。activeTargetId显式指定当前朝向对象；删除选中目标后清空选择，不自动改选。
`Sample = {id,image,width,height,polygon:[[x,y],...],center:[x,y],tip:[x,y]}`。image为冻结ROI无损图，polygon/center/tip是相对该图的归一化坐标；polygon限定目标外观，center→tip明确语义前向，不从轮廓角推断。图像和标注必须绑定，不能保存时重新截图。数量、图像大小、有限坐标、方向长度、有效多边形均校验。

- `nav.perception.load {id}` → `{profile}`
- `nav.perception.save {id,expectedRevision,profile}` → `{profile}`。严格校验、乐观版本冲突、原子写入；不接受静默覆盖。
- `nav.perception.observe {id,image?,deviceId?}` → `{mapId,profileRevision,targetId,status,image,width,height,candidates,selected?}`。
- candidate `{sampleId,score,center:[x,y],tip:[x,y],angle,bbox:[x,y,w,h]}`，RPC坐标归一化到返回快照（像素/x用width，y用height）；内部matcher输出像素，仅RPC边界转换一次。样本输入坐标对应(width-1,height-1)像素中心，两者不可混用。status为 `unconfigured|not_found|ambiguous|matched`，只有唯一可信结果产生selected。无activeTarget/无样本为unconfigured，不回退猜角。

资料与图像大小有限制，样本是本机资源而非训练数据。RPC保持逻辑独立模块，由nav注册入口组合。前端公共类型/封装单独模块导出，不继续扩大原nav.ts。

## 识别策略及边界

首个可解释策略是掩码旋转模板：使用用户标注的图案/中心/前向，搜索平移及旋转，多个样本共同投票；相近竞争目标或朝向不明确时ambiguous，不任意选择。圆形等旋转对称外观不具唯一方向，必须拒识或补充能表达方向的样本。拒绝低纹理/常量模板、无效图像。结果分数不是校准概率，不标作百分比置信度。

初期同尺度，旋转步长有精度上限；缩放/外观/地图旋转模式需要显式配置与独立验证，不冒充世界朝向。输出角度先定义为画面朝向；世界朝向需北向参考，未配置不得混用。性能需有输入像素/样本数预算，预计算旋转样本，不能无限制主线程轮询。

## 交互

右栏目标列表：新建/改名/删除、选择当前目标、同类样本增删。主动作“标注样本”“检测”“实时”。目标与样本是正式数据，不用手动角度替代标注。

标注进入中间大画面编辑态：冻结当前ROI；矩形或多边形圈目标，中心/前向方向线，端点可拖、缩放平移、撤销与取消；确认保存前不修改资料。步骤为圈目标→标方向→保存。切图/切设备或退出时取消未提交草稿；不把标注图复制为下一帧。已有同帧标注保持可见，图像不换帧。

检测与资料必须使用已保存revision；保存中禁用检测。编辑配置与结果按map/device/revision隔离。实时请求串行，停止/切换上下文丢弃过期响应；检测失败保留快照供纠错，不显示旧结果为当前结果。重标注保存新增样本而非覆盖旧样本。

## 验收

- 任意多个目标可以人工明确标注身份、外观、中心和方向，不依赖几何尖角。
- 同帧标注、标记坐标在非方图/黑边/缩放下正确；方向端点拖动有效；取消不写盘。
- 保存重启后数据一致；旧地图可加载且不丢路点；坏数据/版本冲突明确报错。
- 测试包含旋转非三角图案、多目标歧义、同目标多样本、旋转对称、纯色、无目标、越界、多边形、帧/版本竞态。
- TS/ESLint、pytest/Ruff、生产build通过；实际UI验收单独记录，不以单测替代。
- 无角色移动输入，不新增闭环执行；提供独立可调用感知RPC契约，不伪造运行成功。工作流节点/调度器集成不在当前已实现范围。

## 本次交付与验证记录

已实现独立profile/model/store/RPC/matcher、中央AnnotationEditor、目标样本Panel、上下文隔离hook、PNG冻结编码及Workspace接入。profile ROI采用归一化坐标；样本几何同样归一化，像素度量使用(width-1,height-1)。保存具备线程锁、跨进程文件锁、CAS及原子替换。检测预算/模板缓存明确有界。

2026-11-14：引擎导航218项通过、全引擎Ruff通过；前端导航及legacy RPC104项通过、改动范围ESLint通过，typecheck/生产build通过（仍有既有大chunk警告）。未重启用户正在运行的桌面程序。computer-use验证无法进行：orca skills get computer-use报缺少orca.exe。故实际界面与真实游戏识别效果尚未验收，合成回归不代表通用识别率。

当前硬边界：旋转模板仅同尺度、10°搜索步长；低纹理/旋转对称目标可能拒识；输出是画面朝向，不是世界北向。旧nav.pose仍返回地图模板匹配区域中心，未建立人工玩家锚点的地图坐标融合，不应当成角色位置真值；旧A*仍基于显示图阈值而非独立语义costmap。未新增工作流节点与执行器。原map delete未取得感知资料的跨进程锁，删除与保存同时发生仍可能报错；应避免并发删除正在编辑的地图。以上不以本轮局部测试掩盖。

