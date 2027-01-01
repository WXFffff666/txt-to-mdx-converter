# 2027-01-01 · v1.1.2 正式包再验收

此次为使用入口与安全保护的例行真实复测，代码及版本没有改动。

- 由 GitHub 正式 Release 重新下载 `txt-to-mdx-converter-1.1.2.tgz`，大小 11823 B；SHA-256 `3216c204a261b8d907d491bc07385364bfbde337cc458eaba96c669773bf73ba` 与随包校验文件相符。
- 在隔离 Windows 目录通过 `npm install --ignore-scripts ./txt-to-mdx-converter-1.1.2.tgz` 安装，读取安装包版本 1.1.2，实际运行 `txt-to-mdx input output`。没有测试或发布 npm 公共 registry。
- 真实命令三组验收均成功：有效文章独立转换、嵌套引用/列表代码示例原样保留并清理不支持的正文章节；非法UTF-8输入返回非零、上一份输出保留、无错误文件的输出仍生成；文件/目录目标冲突返回非零、冲突文件未覆盖、正常输入仍完成。原始输入保持不变。
- 安装时依赖审计未报告已知漏洞。既有正式发布主线 CI 的 Linux 21 项全过、Windows 20 项过且 1 项因文件系统大小写条件跳过，本次重点验证的是实际已发布的成品完整入口，而非只重复源码构建。

日常使用先保持输入与输出分离，完成后阅读输出预览；文件须为有效 UTF-8。没有更改用户源文件。

[正式 Release](https://github.com/WXFffff666/txt-to-mdx-converter/releases/tag/v1.1.2) · [发布版本双系统 CI](https://github.com/WXFffff666/txt-to-mdx-converter/actions/runs/53140697672)
