# Strata (Debug Edition)

基于 Strata v0.2.28 桌面版的改进版本，主要针对以下问题修复及功能增强。

## 修复内容

### 1. Qwen3.8-Flash-Next Swift IQ2_XS 加载报错 400
使用 Qwen3.8-Flash-Next 的 Swift IQ2_XS 版本时，模型加载后输入问题会提示报错 400（未检测到输入）。具体分析见 [FIX-Swift-IQ2XS-400-NoUserQuery.md](FIX-Swift-IQ2XS-400-NoUserQuery.md)。

### 2. Qwen4-35B-A3B 模型无法快速加载
即使模型已下载好，仍提示"模型下载""参数设置""访问 GitHub"等，无法快速加载。

**解决方法：** 设置环境变量 `STRATA_OFFLINE=1`，即可在模型加载时跳过所有联网检查，直接加载本地模型。以后需要通过 Strata 下载新模型时，将 `STRATA_OFFLINE` 置空即可恢复网络访问。

## 改进内容

### API 请求内容监测
在 Strata API 服务中添加了请求内容查看页面：
- 默认保存最近 60 条请求
- 不写入磁盘
- 最大消耗 10MB 内存

详见 [CHANGES-request-content.md](CHANGES-request-content.md)。

## 快速开始

1. 下载 `strata-desktop.exe`
2. 双击运行，无需安装
3. 按提示完成初始设置

## 系统要求

- Windows 10/11 (x64)
- 无需额外依赖，所有运行时已内置

## 项目结构

```
strata-desktop.exe    # 主程序
uninstall.exe         # 卸载程序
host/                 # Node.js 服务端 + Web UI
control/              # Python 控制层 + 引擎管理
harness/              # DeepSeek Harness（Agent 框架）
node/                 # 内置 Node.js 运行时
```

## License

MIT License — 详见 [LICENSE](LICENSE)
