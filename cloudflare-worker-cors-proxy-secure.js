/**
 * Cloudflare Workers CORS代理（带域名白名单保护）
 */

// 允许访问的域名白名单
const ALLOWED_ORIGINS = [
  'https://mmkj555-png.github.io',
  'http://localhost:1420',  // 本地开发
  'http://127.0.0.1:1420'   // 本地开发
]

addEventListener('fetch', event => {
  event.respondWith(handleRequest(event.request))
})

async function handleRequest(request) {
  // 检查请求来源
  const origin = request.headers.get('Origin')

  // 处理OPTIONS预检请求
  if (request.method === 'OPTIONS') {
    return handleCORS(origin)
  }

  // 验证来源域名
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return new Response('访问被拒绝：域名不在白名单中', {
      status: 403,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': origin
      }
    })
  }

  // 从URL中提取目标API地址
  const url = new URL(request.url)
  const targetUrl = url.pathname.slice(1) + url.search

  if (!targetUrl || !targetUrl.startsWith('http')) {
    return new Response('CORS Proxy - 使用方法: https://your-proxy.workers.dev/https://target-api.com/path', {
      status: 400,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': origin || '*'
      }
    })
  }

  // 复制原始请求
  const modifiedRequest = new Request(targetUrl, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    redirect: 'follow'
  })

  try {
    // 转发请求
    const response = await fetch(modifiedRequest)
    const modifiedResponse = new Response(response.body, response)

    // 添加CORS头
    modifiedResponse.headers.set('Access-Control-Allow-Origin', origin || '*')
    modifiedResponse.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
    modifiedResponse.headers.set('Access-Control-Allow-Headers', '*')
    modifiedResponse.headers.set('Access-Control-Max-Age', '86400')

    return modifiedResponse
  } catch (error) {
    return new Response(`代理请求失败: ${error.message}`, {
      status: 500,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': origin || '*'
      }
    })
  }
}

function handleCORS(origin) {
  const allowOrigin = (origin && ALLOWED_ORIGINS.includes(origin)) ? origin : ALLOWED_ORIGINS[0]

  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': allowOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Max-Age': '86400'
    }
  })
}

/**
 * 使用说明：
 *
 * 1. 这个版本只允许来自白名单域名的访问
 * 2. 可以防止别人滥用您的Worker
 * 3. 如需添加新域名，在ALLOWED_ORIGINS数组中添加即可
 *
 * 配置示例：
 * - 原API地址：https://sub.sailapi.top
 * - 代理地址：https://your-proxy.workers.dev/https://sub.sailapi.top
 */
