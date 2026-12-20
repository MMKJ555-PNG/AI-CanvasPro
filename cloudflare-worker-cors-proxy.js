/**
 * Cloudflare Workers CORS代理
 * 用于解决GitHub Pages网站访问第三方API的跨域问题
 *
 * 部署步骤：
 * 1. 注册Cloudflare账号（免费）: https://dash.cloudflare.com/sign-up
 * 2. 进入Workers & Pages
 * 3. 创建新Worker，粘贴此代码
 * 4. 部署后获得Worker URL，例如：https://your-proxy.your-username.workers.dev
 * 5. 在网站设置中，将API地址改为：https://your-proxy.your-username.workers.dev/https://sub.sailapi.top
 */

addEventListener('fetch', event => {
  event.respondWith(handleRequest(event.request))
})

async function handleRequest(request) {
  // 从URL中提取目标API地址
  // 例如：https://your-proxy.workers.dev/https://api.example.com/v1/models
  const url = new URL(request.url)
  const targetUrl = url.pathname.slice(1) + url.search // 去掉开头的 /

  // 检查是否提供了目标URL
  if (!targetUrl || !targetUrl.startsWith('http')) {
    return new Response('CORS Proxy - 使用方法: https://your-proxy.workers.dev/https://target-api.com/path', {
      status: 400,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    })
  }

  // 复制原始请求的所有信息
  const modifiedRequest = new Request(targetUrl, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    redirect: 'follow'
  })

  try {
    // 转发请求到目标API
    const response = await fetch(modifiedRequest)

    // 创建新的响应，添加CORS头
    const modifiedResponse = new Response(response.body, response)

    // 添加CORS头，允许所有来源访问
    modifiedResponse.headers.set('Access-Control-Allow-Origin', '*')
    modifiedResponse.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
    modifiedResponse.headers.set('Access-Control-Allow-Headers', '*')
    modifiedResponse.headers.set('Access-Control-Max-Age', '86400')

    return modifiedResponse
  } catch (error) {
    return new Response(`代理请求失败: ${error.message}`, {
      status: 500,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': '*'
      }
    })
  }
}

/**
 * 使用示例：
 *
 * 原始API地址：https://sub.sailapi.top/v1/images/generations
 * 代理后地址：https://your-proxy.your-username.workers.dev/https://sub.sailapi.top/v1/images/generations
 *
 * 在设置页面中：
 * - API平台地址填写：https://your-proxy.your-username.workers.dev/https://sub.sailapi.top
 * - API密钥保持不变
 *
 * 安全提示：
 * - 此代理会转发所有请求头（包括Authorization）
 * - 建议只在自己的项目中使用
 * - 不要公开分享您的Worker URL
 * - 考虑添加访问限制（域名白名单）
 */
