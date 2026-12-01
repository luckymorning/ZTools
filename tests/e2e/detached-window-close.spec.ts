import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')
const settingsUrlFragments = ['http://127.0.0.1:15177', 'internal-plugins/setting/index.html']

/**
 * 使用隔离数据目录启动当前构建的 ZTools 测试实例。
 * @param dataRoot 测试实例专用数据目录。
 * @param legacyRoot 测试实例专用旧数据目录。
 * @returns 已启动的 Electron 应用实例。
 */
async function launchTestApp(dataRoot: string, legacyRoot: string): Promise<ElectronApplication> {
  return await electron.launch({
    args: [projectRoot],
    cwd: projectRoot,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => Boolean(entry[1]))
      ),
      ZTOOLS_DATA_ROOT: dataRoot,
      ZTOOLS_E2E: '1',
      ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
      ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
    }
  })
}

/**
 * 读取设置插件正文；视图尚未创建时返回空字符串供轮询继续等待。
 * @param electronApp 当前隔离 Electron 应用实例。
 * @returns 设置插件当前正文，视图尚未出现时返回空字符串。
 */
async function readSettingsText(electronApp: ElectronApplication): Promise<string> {
  return await electronApp.evaluate(async ({ webContents }, urlFragments) => {
    const settingsContents = webContents
      .getAllWebContents()
      .find((contents) => urlFragments.some((fragment) => contents.getURL().includes(fragment)))
    if (!settingsContents || settingsContents.isLoading()) return ''
    return await settingsContents.executeJavaScript('document.body?.innerText || ""')
  }, settingsUrlFragments)
}

test('分离窗口提供可关闭的自定义窗口控制按钮', async ({ browserName: _browserName }, testInfo) => {
  // macOS 使用系统原生交通灯，只有 Windows 与 Linux 绘制自定义控制按钮。
  test.skip(process.platform === 'darwin', 'macOS 分离窗口使用系统交通灯，不渲染自定义按钮')
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-detached-close-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  const titlebarScreenshotPath = testInfo.outputPath('detached-titlebar-controls.png')
  let electronApp: ElectronApplication | null = null

  await fs.mkdir(legacyRoot, { recursive: true })

  try {
    electronApp = await launchTestApp(dataRoot, legacyRoot)
    const page = await electronApp.firstWindow()
    const searchInput = page.locator('.search-input')

    // 进入设置插件，确保分离时挂载的是可稳定等待正文的插件。
    await expect(searchInput).toBeVisible()
    await searchInput.fill('通用设置')
    const settingsResult = page
      .locator('.app-item, .list-item')
      .filter({ hasText: '通用设置' })
      .first()
    await expect(settingsResult).toBeVisible()
    await settingsResult.click()
    await expect
      .poll(() => readSettingsText(electronApp!), { timeout: 15_000 })
      .toContain('紧凑顶部栏')

    // 分离插件并等待独立标题栏窗口出现。
    expect(await page.evaluate(() => window.ztools.detachPlugin())).toMatchObject({
      success: true
    })
    await expect
      .poll(() =>
        electronApp!
          .windows()
          .some((candidate) => candidate.url().includes('detached-titlebar.html'))
      )
      .toBe(true)
    const detachedPage = electronApp
      .windows()
      .find((candidate) => candidate.url().includes('detached-titlebar.html'))
    expect(detachedPage).toBeDefined()

    const detachedTitlebar = detachedPage!.locator('.titlebar')
    await expect(detachedTitlebar).toBeVisible()

    // 三个控制按钮必须可见并可点击，关闭按钮是分离窗口唯一的退出入口。
    const windowControls = detachedPage!.locator('.window-controls')
    await expect(windowControls).toBeVisible()
    await expect(detachedPage!.locator('.window-btn.minimize-btn')).toBeVisible()
    await expect(detachedPage!.locator('.window-btn.maximize-btn')).toBeVisible()
    const closeButton = detachedPage!.locator('.window-btn.close-btn')
    await expect(closeButton).toBeVisible()

    const titlebarScreenshot = await detachedPage!.screenshot({
      path: titlebarScreenshotPath,
      clip: { x: 0, y: 0, width: 800, height: 52 }
    })
    await testInfo.attach('detached-titlebar-controls', {
      body: titlebarScreenshot,
      contentType: 'image/png'
    })

    // 点击关闭按钮后分离窗口应真正销毁，而不是仅隐藏。
    await closeButton.click()
    await expect
      .poll(() =>
        electronApp!
          .windows()
          .some((candidate) => candidate.url().includes('detached-titlebar.html'))
      )
      .toBe(false)
  } finally {
    await electronApp?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
