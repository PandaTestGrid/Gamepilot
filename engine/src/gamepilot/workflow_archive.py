"""工作流目录 ↔ zip 压缩包：整目录导出、从 zip 还原成新工作流。

为什么不是导一份 `graph.json`：识别器模板图在 `templates/`、训练标注在 `annotations.json`
+ `annotations/` —— 只发内存里那张图，别人拿到的就是一个没有模板的空壳，导入回来也
认不出画面。所以「导出工作流」= 把**整个工作流目录**打成 zip；「导入」= 从 zip 还原出
一个完整的新工作流目录，模板 / 标注一个都不少。

zip 结构（顶层目录 = 工作流目录名，目录里保持相对路径）::

    斗技.zip
    └── 斗技/
        ├── workflow.json
        ├── graph.json
        ├── policy.json / jev.json     ← 按类型；其它类型的非空文档也保留，空的跳过
        ├── templates/…                ← 识别器模板 PNG
        ├── annotations.json
        └── annotations/…

**跳过的**（不是工作流内容，而且可能很大 / 正被占用）：

- `.runs/`：每次运行的执行证据（trace / 截图），备份或分享都不需要；
- `__pycache__/`：Python 自己生成的缓存；
- `*.tmp`：原子写留下的临时文件（打包过程中也会生成）。

**空的外来内容文件**（目录里允许同时留其它类型的文档，见 `workflow_files.infer_type`）：
流程工作流里遗留的默认 `jev.json` / 空 `policy.json` 这类**没有真实内容**的文档不跟着打包 ——
它们不是用户数据，打进备份只会让人困惑「一个流程工作流怎么还有个 jev.json」。
但**非空的外来文档照常打包**（历史实验 / 多文档工作流的数据不能丢）；读不出来的坏文件也照常打包。

**符号链接**：导出时跳过、不跟随（跟随会把工作流目录**外面**的文件也打进包里，
备份就不再只是"这个目录的内容"）；导入时整包拒绝符号链接条目（没法安全还原，
硬还原可能指向磁盘上任意位置）。

本模块是**纯文件系统逻辑**，不认识 RPC、不碰 stdout；错误一律是中文 `ValueError`，
文案可以直接显示给用户。
"""

from __future__ import annotations

import os
import re
import shutil
import stat
import tempfile
import zipfile
from typing import Any

from . import workflow_files

#: 打包时整个目录跳过：执行证据、Python 缓存、AI 预览截图缓存
SKIP_DIRS = frozenset({".runs", "__pycache__", ".ai-preview"})
#: 打包时按后缀跳过：原子写用的临时文件
SKIP_SUFFIXES: tuple[str, ...] = (".tmp",)
#: 认成"工作流"的身份文件：新布局清单 / 老布局的 graph.json（导入后由加载时迁移）
IDENTITY_FILES = (workflow_files.MANIFEST_FILE, workflow_files.GRAPH_FILE)
#: Windows 盘符（`C:/…`）：zip 条目里出现它就有逃出目标目录的风险，一律拒绝
_DRIVE_PREFIX = re.compile(r"^[A-Za-z]:")


def _abs(path: str) -> str:
    """统一路径（展开 `~`、绝对化、解析符号链接）—— 和引擎回给前端的路径保持一致。"""
    return os.path.realpath(os.path.abspath(os.path.expanduser(path)))


def _zip_target(target: str) -> str:
    """保存对话框选好的路径 → 实际要写的 .zip 绝对路径（没写 .zip 就补上）。

    只接受绝对路径（或 `~` 开头）：相对路径的落点取决于引擎进程的 cwd，界面那边
    没法预测，用户也找不到文件，所以直接报错。
    """
    raw = (target or "").strip()
    if not raw:
        raise ValueError("缺少导出路径")
    expanded = os.path.expanduser(raw)
    if not os.path.isabs(expanded):
        raise ValueError(f"导出路径必须是绝对路径: {target}")
    if not expanded.lower().endswith(".zip"):
        expanded += ".zip"
    return _abs(expanded)


def _is_symlink(info: zipfile.ZipInfo) -> bool:
    """zip 条目是不是符号链接（Unix 模式位写在 external_attr 高 16 位）。"""
    return stat.S_ISLNK(info.external_attr >> 16)


def _collect(root: str, exclude: set[str], skip_files: set[str]) -> tuple[list[str], list[str]]:
    """收集要打包的 (目录相对路径, 文件相对路径)，都按名字排序、用 `/` 分隔。

    `os.walk` 不跟随符号链接；这里的目录/文件各自再判一次 `islink`（不跟随是默认，
    但符号链接本身会被列出来 —— 我们要的是"根本不打包它"）。`exclude` 里是本次
    导出的目标文件（用户可能把 zip 存进工作流目录里，不能把正在写的包打进自己）；
    `skip_files` 是空内容的外来类型文档（口径在 `workflow_files.empty_foreign_documents`：
    老版本 Jev / 策略编辑器留下的空残留，不是用户数据）。
    """
    directories: list[str] = []
    files: list[str] = []
    for current, dirs, names in os.walk(root):
        dirs[:] = sorted(
            name for name in dirs if name not in SKIP_DIRS and not os.path.islink(os.path.join(current, name))
        )
        for name in dirs:
            directories.append(os.path.relpath(os.path.join(current, name), root).replace(os.sep, "/"))
        for name in sorted(names):
            if name in SKIP_DIRS or name.endswith(SKIP_SUFFIXES):
                continue
            path = os.path.join(current, name)
            relative = os.path.relpath(path, root).replace(os.sep, "/")
            if relative in skip_files:
                continue
            if os.path.islink(path):
                continue
            if os.path.normcase(os.path.abspath(path)) in exclude:
                continue
            files.append(relative)
    directories.sort()
    return directories, files


def export_workflow(root: str, target: str) -> dict[str, Any]:
    """把工作流目录 `root` 打包成 zip `target`，返回 `{target, files, bytes}`。

    - `root` 必须是工作流目录（有清单；老布局认 `graph.json`），否则中文报错；
    - `target` 是保存对话框选的绝对路径：不是 `.zip` 结尾就补，父目录不存在就建；
    - zip 里顶层目录 = 工作流目录名（`斗技/workflow.json`、`斗技/templates/…`）；
    - 空的外来类型文档（流程目录里遗留的默认 `jev.json` / 空 `policy.json`）不打包；
    - 先写同目录临时文件再 `os.replace` 原子替换：中途失败不会留下半个 zip；
    - `files` = 打进包的文件数（目录条目不算），`bytes` = zip 文件大小。
    """
    source = _abs(root)
    if not workflow_files.has_workflow(source):
        raise ValueError(f"工作流目录不存在: {source}")
    top = os.path.basename(source.rstrip(os.sep))
    if not top:
        raise ValueError(f"工作流目录不存在: {source}")
    path = _zip_target(target)
    parent = os.path.dirname(path)
    os.makedirs(parent, exist_ok=True)
    exclude = {os.path.normcase(os.path.abspath(path))}
    try:
        declared = workflow_files.read_type(source)
    except OSError:
        declared = workflow_files.DEFAULT_WORKFLOW_TYPE
    skip_files = set(workflow_files.empty_foreign_documents(source, declared))
    directories, files = _collect(source, exclude, skip_files)
    descriptor, temporary = tempfile.mkstemp(dir=parent, suffix=".tmp")
    os.close(descriptor)
    try:
        with zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED) as archive:
            # 目录条目也写：`templates/` 还没录模板时是空目录，只写文件的话导入会丢它
            for relative in ["", *directories]:
                folder = zipfile.ZipInfo(f"{top}/{relative}/" if relative else f"{top}/")
                folder.external_attr = (stat.S_IFDIR | 0o755) << 16
                archive.writestr(folder, b"")
            for relative in files:
                archive.write(os.path.join(source, *relative.split("/")), f"{top}/{relative}")
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return {"target": path, "files": len(files), "bytes": os.path.getsize(path)}


def _safe_members(archive: zipfile.ZipFile) -> list[tuple[str, str]]:
    """校验 zip 的所有条目路径，返回 `[(归一化成员名, 原始条目名)]`。

    防 zip slip（这个包可能是别人发来的）：绝对路径、盘符、`\\` 分隔、任何一段 `..`、
    符号链接条目 —— 全部拒绝，报中文错误。先在**解压之前**整包校验一遍，坏包一个字节
    都不会落到磁盘上。

    **原始条目名要留着**：`archive.open()` 按名字精确匹配，`./斗技/x`、`斗技//x` 这类
    冗余写法归一化之后名字就变了，必须用原始名去读。
    """
    members: list[tuple[str, str]] = []
    for info in archive.infolist():
        name = info.filename
        if "\x00" in name:
            raise ValueError(f"压缩包里有非法条目: {name!r}")
        normalized = name.replace("\\", "/")
        if normalized.startswith("/") or _DRIVE_PREFIX.match(normalized) or normalized.startswith("//"):
            raise ValueError(f"压缩包里有绝对路径条目，拒绝导入: {name}")
        if _is_symlink(info):
            raise ValueError(f"压缩包里有符号链接条目，拒绝导入: {name}")
        parts = [part for part in normalized.split("/") if part not in ("", ".")]
        if ".." in parts:
            raise ValueError(f"压缩包里有越级路径条目，拒绝导入: {name}")
        if not parts:
            continue
        member = "/".join(parts)
        members.append((f"{member}/" if normalized.endswith("/") else member, name))
    return members


def _content_prefix(members: list[tuple[str, str]]) -> str:
    """zip 里工作流内容所在的前缀：`""`（直接放在根上）或唯一的顶层目录 `"名字/"`。

    我们导出的包永远是后者；也接受用户自己压的"根上就是 workflow.json"的包。
    顶层不是唯一目录、或者那个目录里也没有身份文件 → 报「压缩包里没有工作流」。
    """
    files = {member for member, _ in members if not member.endswith("/")}
    if any(identity in files for identity in IDENTITY_FILES):
        return ""
    tops = {member.split("/", 1)[0] for member, _ in members}
    if len(tops) == 1:
        prefix = f"{next(iter(tops))}/"
        if any(f"{prefix}{identity}" in files for identity in IDENTITY_FILES):
            return prefix
    raise ValueError("压缩包里没有工作流")


def import_workflow(archive_path: str, base: str, name: str) -> str:
    """把工作流 zip 解压成 `base/name` 下的新工作流目录，返回新 root。

    - `base` 是**当前工作区根**，`name` 是已经校验过的工作流名（重名由调用方换名）；
    - 先解到工作区根下的隐藏临时目录（`.` 开头，列表不会把它当工作流），完整校验
      `has_workflow` 后再 `os.replace` 到最终名字：中途失败不会留下半个工作流；
    - 包里有工作流（根上或唯一顶层目录里有 `workflow.json` / 老 `graph.json`）才导入；
    - 老布局（只有 `graph.json`）允许：`has_workflow` 认它，加载时会自动迁移。
    """
    source = _abs(archive_path)
    if not os.path.isfile(source):
        raise ValueError(f"压缩包不存在: {source}")
    root = _abs(base)
    if not os.path.isdir(root):
        raise ValueError(f"工作区目录不存在: {root}")
    target = os.path.join(root, name)
    if os.path.dirname(target) != root:
        # 兜底护栏：名字由 RPC 层 validate_name 校验过，这里再确认一次它落不出工作区根
        raise ValueError(f"工作流名不合法: {name}")
    if os.path.exists(target):
        raise ValueError(f"已经有叫「{name}」的工作流了")
    try:
        staging = tempfile.mkdtemp(dir=root, prefix=".import-", suffix=".tmp")
    except OSError as error:  # 工作区不可写（只读盘 / 权限）
        raise ValueError(f"导入失败：工作区目录不可写（{root}）：{error}") from error
    try:
        with zipfile.ZipFile(source) as archive:
            members = _safe_members(archive)
            prefix = _content_prefix(members)
            for member, entry in members:
                relative = member[len(prefix) :]
                if not relative:
                    continue
                destination = os.path.join(staging, *relative.rstrip("/").split("/"))
                if member.endswith("/"):
                    os.makedirs(destination, exist_ok=True)
                    continue
                os.makedirs(os.path.dirname(destination), exist_ok=True)
                with archive.open(entry) as payload, open(destination, "wb") as handle:
                    shutil.copyfileobj(payload, handle)
        if not workflow_files.has_workflow(staging):
            raise ValueError("压缩包里没有工作流")
        try:
            os.replace(staging, target)
        except OSError as error:  # 目标在解压期间被别人建了 / 被占用
            raise ValueError(f"导入失败：无法创建「{name}」（{error}）") from error
    except zipfile.BadZipFile as error:
        shutil.rmtree(staging, ignore_errors=True)
        raise ValueError(f"不是有效的 zip 压缩包: {source}") from error
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return target


__all__ = [
    "IDENTITY_FILES",
    "SKIP_DIRS",
    "SKIP_SUFFIXES",
    "export_workflow",
    "import_workflow",
]
