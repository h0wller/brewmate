import { describe, expect, it } from 'vitest'
import { MAX_SINGLE_UM, visibleCandidateBands, inspectPhotoCandidates, foregroundPileFraction, photoQualityBlock, detectCoinCircle, equivDiameterUm, otsu, particleAreaLimits, scaleFromPoints, segment, summarize, toGray, computeSieveCalibrationFactor } from './analyze'
import type { Img } from './analyze'

interface Disc { x: number; y: number; r: number }

/* Светлая «бумага» и тёмные круглые «частицы» известного размера */
function makeImage(W: number, H: number, discs: Disc[], bg = 240, fg = 40): Img {
  const data = new Uint8ClampedArray(W * H * 4)
  for (let i = 0; i < W * H; i++) { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = bg; data[i * 4 + 3] = 255 }
  for (const d of discs) {
    for (let y = Math.max(0, Math.floor(d.y - d.r)); y <= Math.min(H - 1, Math.ceil(d.y + d.r)); y++) {
      for (let x = Math.max(0, Math.floor(d.x - d.r)); x <= Math.min(W - 1, Math.ceil(d.x + d.r)); x++) {
        if ((x - d.x) ** 2 + (y - d.y) ** 2 <= d.r ** 2) {
          const k = (y * W + x) * 4
          data[k] = data[k + 1] = data[k + 2] = fg
        }
      }
    }
  }
  return { data, width: W, height: H }
}

/* Сетка: каждая частица в своей ячейке, не касается соседей */
function grid(cols: number, rows: number, cell: number, radius: (i: number) => number, margin = 30): Disc[] {
  const out: Disc[] = []
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c
    out.push({ x: margin + c * cell + cell / 2, y: margin + r * cell + cell / 2, r: radius(i) })
  }
  return out
}

const PX_PER_MM = 20 // радиус 6 px = диаметр 0,6 мм = 600 мкм
const SIZE = 30 * 2 + 15 * 40

describe('масштаб', () => {
  it('пикселей на миллиметр по двум краям монеты', () => {
    expect(scaleFromPoints({ x: 0, y: 0 }, { x: 300, y: 400 }, 25)).toBe(20)
    expect(scaleFromPoints({ x: 5, y: 5 }, { x: 5, y: 5 }, 25)).toBeNull()
    expect(scaleFromPoints({ x: 0, y: 0 }, { x: 10, y: 0 }, 0)).toBeNull()
  })
  it('диаметр круга той же площади', () => {
    expect(Math.round(equivDiameterUm(Math.PI * 36, 20))).toBe(600)
  })
})

describe('порог Оцу', () => {
  it('отделяет тёмное от светлого', () => {
    const img = makeImage(100, 100, [{ x: 50, y: 50, r: 20 }])
    const t = otsu(toGray(img))
    expect(t).toBeGreaterThanOrEqual(40)
    expect(t).toBeLessThan(240)
  })
})

describe('измерение размера', () => {
  const img = makeImage(SIZE, SIZE, grid(15, 15, 40, () => 6))
  const stats = summarize(segment(img), PX_PER_MM)

  it('находит все частицы и размер ≈ 600 мкм', () => {
    expect(stats).not.toBeNull()
    expect(stats!.n).toBe(225)
    expect(Math.abs(stats!.d50 - 600) / 600).toBeLessThan(0.06)
    expect(Math.abs(stats!.d10 - 600) / 600).toBeLessThan(0.08)
    expect(stats!.span).toBeLessThan(0.2)
    expect(stats!.flags).toEqual([])
  })

  it('коэффициент коррекции пропорционально масштабирует D10, D50 и D90', () => {
    const corrected = summarize(segment(img), PX_PER_MM, { calibrationFactor: 0.82 })!
    expect(corrected.d10).toBeCloseTo(stats!.d10 * 0.82, 8)
    expect(corrected.d50).toBeCloseTo(stats!.d50 * 0.82, 8)
    expect(corrected.d90).toBeCloseTo(stats!.d90 * 0.82, 8)
    expect(summarize(segment(img), PX_PER_MM)!.d50).toBeCloseTo(stats!.d50, 8)
    expect(summarize(segment(img), PX_PER_MM, { calibrationFactor: 9 })!.d50).toBeCloseTo(stats!.d50 * 1.45, 8)
    expect(summarize(segment(img), PX_PER_MM, { calibrationFactor: 0.1 })!.d50).toBeCloseTo(stats!.d50 * 0.55, 8)
  })

  it('более мелкий помол даёт меньший D50, более крупный — больший', () => {
    const fine = summarize(segment(makeImage(SIZE, SIZE, grid(15, 15, 40, () => 4))), PX_PER_MM)!
    const coarse = summarize(segment(makeImage(SIZE, SIZE, grid(15, 15, 40, () => 9))), PX_PER_MM)!
    expect(fine.d50).toBeLessThan(stats!.d50)
    expect(coarse.d50).toBeGreaterThan(stats!.d50)
  })

  it('смесь: по объёму преобладают крупные, поэтому D50 по объёму больше D50 по числу', () => {
    const mix = summarize(segment(makeImage(SIZE, SIZE, grid(15, 15, 40, i => (i % 3 === 0 ? 9 : 4)))), PX_PER_MM)!
    expect(mix.d50).toBeGreaterThan(mix.d50n)
    expect(mix.span).toBeGreaterThan(0.2)
  })

  it('частицы на краю кадра и мелкий шум не считаются', () => {
    const discs = [...grid(15, 15, 40, () => 6), { x: 2, y: 300, r: 8 }, { x: 40, y: 16, r: 1 }]
    const seg = segment(makeImage(SIZE, SIZE, discs), { minArea: 6 })
    expect(seg.particles.length).toBe(225)
    expect(seg.dropped.border).toBeGreaterThan(0)
  })

  it('монета и другие отмеченные круги исключаются', () => {
    const coin: Disc = { x: 300, y: 300, r: 100 }
    const withCoin = makeImage(SIZE, SIZE, [...grid(15, 15, 40, () => 6).filter(d => Math.hypot(d.x - 300, d.y - 300) > 130), coin])
    const raw = summarize(segment(withCoin), PX_PER_MM)!
    const excl = summarize(segment(withCoin, { exclude: [{ cx: 300, cy: 300, r: 100 }] }), PX_PER_MM)!
    expect(raw.d90).toBeGreaterThan(2000)            // без исключения монета «ломает» результат
    expect(Math.abs(excl.d90 - 600) / 600).toBeLessThan(0.1)
  })
})

describe('калибровка по ситам', () => {
  it('считает отношение ситового D50 к сырому D50 и ограничивает коэффициент', () => {
    expect(computeSieveCalibrationFactor(900, '600-900')).toBeCloseTo(735 / 900, 8)
    expect(computeSieveCalibrationFactor(0, '600-900')).toBeNull()
    expect(computeSieveCalibrationFactor(-1, '600-900')).toBeNull()
    expect(computeSieveCalibrationFactor(1, 'over-1400')).toBe(1.45)
    expect(computeSieveCalibrationFactor(10000, 'under-600')).toBe(0.55)
  })
})

describe('предупреждения о качестве', () => {
  it('мало частиц', () => {
    const s = summarize(segment(makeImage(400, 400, grid(4, 4, 80, () => 6))), PX_PER_MM)!
    expect(s.flags).toContain('few_particles')
  })
  it('слишком густо', () => {
    const s = summarize(segment(makeImage(SIZE, SIZE, grid(20, 20, 28, () => 12, 10))), PX_PER_MM)!
    expect(s.coverage).toBeGreaterThan(0.3)
    expect(s.flags).toContain('too_dense')
  })
  it('слишком далёкий снимок: мелочь не видна', () => {
    const s = summarize(segment(makeImage(SIZE, SIZE, grid(15, 15, 40, () => 2.5))), PX_PER_MM)!
    expect(s.flags).toContain('low_resolution')
  })
  it('комки: несколько крупных пятен несут основной объём', () => {
    const small = grid(15, 15, 40, () => 4).filter((_, i) => i % 5 !== 0)
    const blobs = [60, 220, 380, 540].map(c => ({ x: c + 20, y: 20 + 0, r: 22 }))
    const s = summarize(segment(makeImage(SIZE, SIZE, [...small.filter(d => d.y > 80), ...blobs.map(b => ({ ...b, y: 50 }))])), PX_PER_MM)!
    expect(s.flags).toContain('clumps')
  })
  it('пустой кадр — нет результата', () => {
    expect(summarize(segment(makeImage(100, 100, [])), PX_PER_MM)).toBeNull()
  })
})

/* Боевой путь экрана: segment с maxArea (лист-ROI, локальный порог, фильтры формы) + summarize.
   Замер не должен зависеть от ожиданий: на «лабораторном» кадре он совпадает с простым путём. */
describe('боевой путь с границами одиночной крупинки', () => {
  const run = (img: Img) => {
    const lim = particleAreaLimits(PX_PER_MM)
    return { seg: segment(img, lim), stats: summarize(segment(img, lim), PX_PER_MM) }
  }

  it('границы площади: 95 мкм — шум, 2,5 мм — предел одиночной крупинки', () => {
    const hi = particleAreaLimits(60)                      // 60 px/мм: 95 мкм ≈ 5,7 px
    expect(Math.abs(hi.minArea - Math.PI * (0.095 * 60 / 2) ** 2)).toBeLessThan(1)
    expect(Math.abs(hi.maxArea - Math.PI * (MAX_SINGLE_UM / 1000 * 60 / 2) ** 2)).toBeLessThan(2)
    expect(particleAreaLimits(5).minArea).toBe(4)          // у далёкого снимка нижняя граница не падает ниже 4 px²
  })

  for (const um of [400, 600, 900, 1200, 1600]) it(`размер ${um} мкм измеряется так же, как простым путём (±5 %)`, () => {
    const r = um / 1000 * PX_PER_MM / 2
    const cell = Math.ceil(r * 2) + 14
    const n = Math.floor(900 / cell)
    const discs: Disc[] = []
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) discs.push({ x: 40 + a * cell + cell / 2, y: 40 + b * cell + cell / 2, r })
    const img = makeImage(1000, 1000, discs)
    const simple = summarize(segment(img), PX_PER_MM)!
    const { stats } = run(img)
    expect(stats).not.toBeNull()
    expect(Math.abs(stats!.d50 - simple.d50) / simple.d50).toBeLessThan(0.05)
    expect(Math.abs(stats!.d50 - um) / um).toBeLessThan(0.08)
  })

  it('слипшийся комок не считается частицей и даёт предупреждение, остальной замер не искажается', () => {
    const small = grid(15, 15, 40, () => 6).filter(d => d.y > 150)
    const blob: Disc = { x: 300, y: 100, r: 50 }              // диаметр 5 мм — комок
    const { seg, stats } = run(makeImage(SIZE, SIZE, [...small, blob]))
    expect(seg.dropped.clumps).toBeGreaterThan(0)
    expect(seg.clumps.length).toBeGreaterThan(0)
    expect(stats!.flags).toContain('clumps')
    expect(Math.abs(stats!.d50 - 600) / 600).toBeLessThan(0.08)
  })

  it('вытянутая «соринка» (волос, волокно) не считается частицей', () => {
    const img = makeImage(SIZE, SIZE, grid(15, 15, 40, () => 6))
    const px = img.data as Uint8ClampedArray
    for (let x = 100; x < 160; x++) for (let y = 20; y < 24; y++) {   // 60×4 px
      const k = (y * SIZE + x) * 4
      px[k] = px[k + 1] = px[k + 2] = 40
    }
    const { seg } = run(img)
    expect(seg.dropped.shape).toBeGreaterThan(0)
  })
})

describe('автопоиск монеты', () => {
  it('находит серый круг на белой бумаге (центр ±20 px, радиус ±25 %)', () => {
    const W = 800, H = 600
    const coin: Disc = { x: 406, y: 140, r: 96 }
    const img = makeImage(W, H, [coin], 240, 150)
    const c = detectCoinCircle(img)
    expect(Math.hypot(c.cx - coin.x, c.cy - coin.y)).toBeLessThan(20)
    expect(c.r).toBeGreaterThan(coin.r * 0.75)
    expect(c.r).toBeLessThan(coin.r * 1.25)
  })
  it('на пустой бумаге возвращает запасное кольцо в пределах кадра', () => {
    const c = detectCoinCircle(makeImage(800, 600, [], 240, 150))
    expect(c.cx).toBeGreaterThan(0); expect(c.cx).toBeLessThan(800)
    expect(c.cy).toBeGreaterThan(0); expect(c.cy).toBeLessThan(600)
    expect(c.r).toBeGreaterThan(0)
  })
})

describe('physical QA #197: reject neutral background and unreliable photo estimates', () => {
  it('rejects mid-gray paper texture but preserves dark neutral and brown particles', () => {
    const img = makeImage(500, 500, [{x:100,y:100,r:6},{x:200,y:100,r:6},{x:300,y:100,r:6}],240,140)
    const data = img.data as Uint8ClampedArray
    for(let y=94;y<=106;y++)for(let x=194;x<=206;x++)if((x-200)**2+(y-100)**2<=36){
      const i=(y*500+x)*4;data[i]=165;data[i+1]=135;data[i+2]=100
    }
    for(let y=94;y<=106;y++)for(let x=294;x<=306;x++)if((x-300)**2+(y-100)**2<=36){
      const i=(y*500+x)*4;data[i]=data[i+1]=data[i+2]=40
    }
    const seg=segment(img,particleAreaLimits(20))
    expect(seg.particles.map(p=>Math.round(p.cx)).sort()).toEqual([200,300])
    // Background is now removed before component labeling, rather than
    // counted as a shape rejection. Require identical measured candidates
    // with and without the neutral background defect.
    const cleanPixels = new Uint8ClampedArray(data)
    for(let y=94;y<=106;y++)for(let x=94;x<=106;x++){
      const i=(y*500+x)*4;cleanPixels[i]=cleanPixels[i+1]=cleanPixels[i+2]=240
    }
    expect(seg.particles).toEqual(segment({...img,data:cleanPixels},particleAreaLimits(20)).particles)
    expect(seg.clumps).toHaveLength(0)
  })
  it('rejects a broad field of neutral paper texture with adaptive threshold', () => {
    const img = makeImage(SIZE,SIZE,grid(15,15,40,()=>6),240,145)
    const seg = segment(img,particleAreaLimits(20))
    expect(seg.particles).toEqual([])
    expect(summarize(seg,20)).toBeNull()
  })
  it('quality gate does not reject a clean separated reference', () => {
    const seg=segment(makeImage(SIZE,SIZE,grid(15,15,40,()=>6)),particleAreaLimits(20))
    expect(photoQualityBlock(seg,summarize(seg,20)!)).toBeNull()
  })
  it('rejects clump burden seen in owner report (435 accepted / 87 rejected)', () => {
    const clean=segment(makeImage(SIZE,SIZE,grid(15,15,40,()=>6)),particleAreaLimits(20))
    const seg={...clean,particles:Array.from({length:435},()=>clean.particles[0]),clumps:Array.from({length:87},()=>clean.particles[0])}
    expect(photoQualityBlock(seg,summarize(seg,20)!)).toBe('dominant_clumps')
  })
  it('rejects a large pile even if component count is small', () => {
    const seg=segment(makeImage(SIZE,SIZE,[...grid(15,15,40,()=>6).filter(d=>d.y>250),{x:300,y:120,r:100}]),particleAreaLimits(20))
    expect(photoQualityBlock(seg,summarize(seg,20)!)).not.toBeNull()
  })
  it('rejects few, dense and low-resolution evidence', () => {
    const seg=segment(makeImage(SIZE,SIZE,grid(15,15,40,()=>6)),particleAreaLimits(20))
    const stats=summarize(seg,20)!
    for(const flag of ['few_particles','too_dense','low_resolution'] as const)
      expect(photoQualityBlock(seg,{...stats,flags:[flag]})).toBe(flag)
  })
})

describe('independent foreground guard (#199)', () => {
  const opts = particleAreaLimits(20)
  it('detects a dense connected pile even when adaptive segmentation erodes its interior', () => {
    const grains = grid(15, 15, 40, () => 6).filter(d => d.y > 350)
    const img = makeImage(SIZE, SIZE, [...grains, { x: 300, y: 160, r: 125 }])
    expect(foregroundPileFraction(img, opts)).toBeGreaterThan(0.4)
  })
  it('separated grains do not trigger the pile guard', () => {
    expect(foregroundPileFraction(makeImage(SIZE, SIZE, grid(15, 15, 40, () => 6)), opts)).toBe(0)
  })
  it('excludes the scale coin at the pixel level before labeling', () => {
    const coin = {x:300,y:300,r:100}
    const img=makeImage(SIZE,SIZE,[coin,...grid(15,15,40,()=>6).filter(d=>Math.hypot(d.x-300,d.y-300)>140)])
    expect(foregroundPileFraction(img, {...opts,exclude:[{cx:300,cy:300,r:100}]})).toBe(0)
    expect(foregroundPileFraction(img, opts)).toBeGreaterThan(0.4)
  })
  it('quality gate rejects dense foreground even when accepted clump estimate is deceptively small', () => {
    const seg=segment(makeImage(SIZE,SIZE,grid(15,15,40,()=>6)),opts)
    expect(photoQualityBlock({...seg, foregroundPileFraction:0.91},summarize(seg,20)!)).toBe('dominant_clumps')
  })
})

describe('foreground and limited observation (#201)', () => {
  it('does not count moderate neutral shadows as grains, retains warm and very dark grains', () => {
    const img=makeImage(500,500,[{x:100,y:100,r:8},{x:200,y:100,r:8},{x:300,y:100,r:8}],240,100)
    const px=img.data as Uint8ClampedArray
    for(let y=92;y<=108;y++)for(let x=192;x<=208;x++)if((x-200)**2+(y-100)**2<=64){
      const p=(y*500+x)*4;px[p]=155;px[p+1]=115;px[p+2]=75
    }
    for(let y=92;y<=108;y++)for(let x=292;x<=308;x++)if((x-300)**2+(y-100)**2<=64){
      const p=(y*500+x)*4;px[p]=px[p+1]=px[p+2]=40
    }
    expect(segment(img,particleAreaLimits(20)).particles.map(p=>Math.round(p.cx)).sort()).toEqual([200,300])
  })
  it('preserves a dense dark interior instead of reporting only its fragments', () => {
    const img=makeImage(SIZE,SIZE,[{x:300,y:300,r:100}])
    const s=segment(img,particleAreaLimits(20))
    expect(s.particles).toHaveLength(0)
    expect(s.clumps).toHaveLength(1)
    expect(s.clumps[0].area).toBeGreaterThan(30000)
    expect(s.coverage).toBeGreaterThan(0.06)
  })
  it('excludes the confirmed coin before connected-component labeling', () => {
    const img=makeImage(500,500,[{x:200,y:200,r:70},{x:280,y:200,r:9}])
    const s=segment(img,{...particleAreaLimits(20),exclude:[{cx:200,cy:200,r:60}]})
    expect(s.particles).toHaveLength(1)
    expect(s.particles[0].cx).toBeGreaterThan(270)
    expect(s.clumps).toHaveLength(0)
  })
  it('reports only resolved candidates in broad uncalibrated projected-size bands', () => {
    const clean=segment(makeImage(SIZE,SIZE,grid(15,15,40,()=>6)),particleAreaLimits(20))
    const particle=clean.particles[0]
    const p=(um:number)=>({...particle,area:Math.PI*(um/1000*20/2)**2})
    const s={...clean,particles:[p(100),p(300),p(550),p(900),p(1100),p(2100)],clumps:[p(3000)]}
    expect(visibleCandidateBands(s,20)).toEqual([
      {minUm:200,maxUm:500,count:1},{minUm:500,maxUm:1000,count:2},
      {minUm:1000,maxUm:2000,count:1},{minUm:2000,maxUm:null,count:1},
    ])
    expect(visibleCandidateBands(s,0)).toEqual([])
    expect(visibleCandidateBands({...s,particles:[p(100)]},20)).toEqual([])
  })
})

describe('photo resolution contract (#203)', () => {
  const scale=20
  const clean=segment(makeImage(SIZE,SIZE,grid(15,15,40,()=>6)),particleAreaLimits(scale))
  const tiny={...clean.particles[0],area:4}
  it('excludes sub-resolution candidates from overlay and all photo percentiles', () => {
    const mixed={...clean,particles:[...clean.particles,...Array.from({length:500},()=>tiny)]}
    const r=inspectPhotoCandidates(mixed,scale)
    expect(r.unresolved).toBe(500)
    expect(r.seg.particles).toEqual(clean.particles)
    expect(r.stats).toEqual(summarize(clean,scale))
    expect(visibleCandidateBands(r.seg,scale).reduce((n,b)=>n+b.count,0)).toBe(r.stats!.n)
    expect(mixed.particles).toHaveLength(725)
  })
  it('cannot manufacture a usable measurement from unresolved spots alone', () => {
    const r=inspectPhotoCandidates({...clean,particles:Array.from({length:200},()=>tiny)},scale)
    expect(r.stats).toBeNull()
    expect(r.seg.particles).toEqual([])
    expect(r.unresolved).toBe(200)
  })
  it('retains prior rejection and does not promote a filtered dense image', () => {
    const mixed={...clean,particles:[...clean.particles,tiny],foregroundPileFraction:0.91}
    const r=inspectPhotoCandidates(mixed,scale)
    expect(r.block).toBe('dominant_clumps')
    expect(r.seg.foregroundPileFraction).toBe(0.91)
    expect(r.unresolved).toBe(1)
  })
  it('uses qualified count for few-particle refusal', () => {
    const mixed={...clean,particles:[...clean.particles.slice(0,100),...Array.from({length:100},()=>tiny)]}
    const r=inspectPhotoCandidates(mixed,scale)
    expect(r.stats!.n).toBe(100)
    expect(r.block).not.toBeNull()
  })
  it('leaves a clean resolved frame unchanged', () => {
    const r=inspectPhotoCandidates(clean,scale)
    expect(r.seg.particles).toEqual(clean.particles)
    expect(r.unresolved).toBe(0)
    expect(r.block).toBeNull()
  })
})
