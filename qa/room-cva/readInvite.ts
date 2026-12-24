import { expect, type Page } from '@playwright/test'

export async function readInvite(host: Page) {
  const img = host.getByRole('img',{name:'QR-код для входа в комнату'})
  await expect(img).toBeVisible()
  const link = await host.getByRole('link',{name:'Ссылка для участника'}).getAttribute('href')
  expect(new URL(link!).origin).toBe(new URL(host.url()).origin)
  expect(new URL(link!).hash).toMatch(/^#\/cupping-room\/[a-f0-9]{32}$/)
  if (process.env.BM_QA_JSQR) {
    await host.addScriptTag({path:process.env.BM_QA_JSQR})
    const encoded = await img.evaluate(async svg => {
      const image = new Image()
      const xml = new XMLSerializer().serializeToString(svg)
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml)
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 440
      const renderer = canvas.getContext('2d')!
      renderer.drawImage(image,0,0,440,440)
      const pixels = renderer.getImageData(0,0,440,440)
      const decode = (window as unknown as {jsQR:(d:Uint8ClampedArray,w:number,h:number)=>{data:string}|null}).jsQR
      return decode(pixels.data,440,440)?.data ?? null
    })
    expect(encoded).toBe(link)
    return encoded!
  }
  return link!
}
