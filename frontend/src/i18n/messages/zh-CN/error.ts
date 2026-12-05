export default {
  "error.retry": "请求失败，请重试。",
  "error.login": "登录失败。请核对账号和密码，或稍后重试。",
  "error.unauthorized": "身份验证失败，请核对凭证。",
  "error.access_denied": "当前账号没有此操作的权限。",
  "error.csrf_denied": "跨站请求已拒绝，请从当前控制台地址操作。",
  "error.rate_limited": "请求过于频繁，请稍后重试。",
  "error.invalid": "请求无效，请核对输入。",
  "error.target_busy": "此目标已有任务在执行。",
  "error.secret_unavailable": "所需版本的密钥不可用。",
  "error.not_found": "找不到此资源。",
  "error.recovery": "部署正在等待恢复。",
  "error.unavailable": "服务暂不可用，请稍后重试。",
  "error.http": "请求失败（HTTP {status}）",
  "error.gateway": "服务返回 HTTP {status}，请检查网关连接。"
} as const;
