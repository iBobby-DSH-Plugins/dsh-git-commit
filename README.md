# Git 提交面板

简体中文 · [English](https://github.com/iBobby-DSH-Plugins/dsh-git-commit/blob/main/README.en.md)

在会话浮窗中查看多个仓库的改动，用 DSH 模型生成提交信息并提交。

![主仓库 main 和 calendar 子仓库的改动与提交按钮](https://raw.githubusercontent.com/iBobby-DSH-Plugins/dsh-git-commit/main/docs/images/repositories.webp)

已验证 DSH 0.3.0-rc.4 的源码、自动化检查及隔离 Web 加载，尚未在该版 Desktop 实测。

插件声明的 Node.js 版本范围 `>=22.22.1`

## 安装与使用

在 DSH Desktop 的「插件 → 添加插件 → Git 仓库」中粘贴以下地址，安装后完全退出并重新打开 DSH。

```text
https://github.com/iBobby-DSH-Plugins/dsh-git-commit.git
```

打开 Git 工作区或包含多个仓库的目录，拖动面板到合适位置。按仓库核对分支和增删行数，再选择单独或批量提交。

## 会提交哪些改动？

- 子仓库默认勾选。「提交全部仓库」会包含所有勾选的子仓库。
- 已暂存时只提交暂存区。否则先暂存全部未忽略且未被面板排除的改动，再交给配置的模型生成信息。生成失败时改动仍保留在暂存区。
- **提交不会自动推送**。推送和「合并并删除」需要单独操作。后者合入本地默认分支，成功后删除本地源分支。

[面板设置](https://github.com/iBobby-DSH-Plugins/dsh-git-commit/blob/main/docs/CONFIGURATION.md) · [安装与排错](https://github.com/iBobby-DSH-Plugins/dsh-git-commit/blob/main/docs/INSTALLATION.md) · [Git 操作细节](https://github.com/iBobby-DSH-Plugins/dsh-git-commit/blob/main/docs/ARCHITECTURE.md)

## 来源与许可

iBobby 的原创代码和文档采用 [MITNC-1.0](LICENSE)。[参考项目与依赖许可](https://github.com/iBobby-DSH-Plugins/dsh-git-commit/blob/main/THIRD_PARTY.md)
