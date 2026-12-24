# Reproducible, hand-labelled synthetic examples; not a real package corpus.
from PIL import Image,ImageDraw,ImageFont
from pathlib import Path
import json
base=Path(__file__).parent
out=base/'fixtures'
out.mkdir(exist_ok=True)
font_path='/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
samples=[
('explicit-en', ['Name: Sample Lot A','Country: Rwanda','Variety: Bourbon','Process: washed','Roast date: 2026-12-01'],dict(name='Sample Lot A',origin='Rwanda',variety='Bourbon',process='washed',roastDate='2026-12-01'),42,False),
('explicit-ru', ['Название: Лот Бета','Страна: Эфиопия','Сорт: Гейша','Обработка: натуральная','Дата обжарки: 14.12.2026'],dict(name='Лот Бета',origin='Эфиопия',variety='Гейша',process='natural',roastDate='2026-12-14'),39,False),
('mixed', ['Название: Luna 12','Origin: Колумбия','Variety: Castillo','Обработка: honey','Roast date: 2026-12-14'],dict(name='Luna 12',origin='Колумбия',variety='Castillo',process='honey',roastDate='2026-12-14'),40,False),
('unknown', ['Country: Kenya','Process: mystery','Packed: 250 g','Best before: 2027-01-01'],dict(origin='Kenya'),38,False),
('conflict', ['Name: Alpha','Name: Beta','Country: Rwanda','Country: Burundi','Process: washed','Process: honey'],dict(),38,False),
('glare-small', ['Name: Mist','Country: Peru','Variety: Typica','Process: washed','Roast date: 2026-12-14'],dict(name='Mist',origin='Peru',variety='Typica',process='washed',roastDate='2026-12-14'),29,True),
]
manifest=[]
for name,lines,expect,size,glare in samples:
    im=Image.new('RGB',(960,520),(244,241,231))
    d=ImageDraw.Draw(im);font=ImageFont.truetype(font_path,size)
    for i,line in enumerate(lines):
        d.text((62,55+i*65),line,font=font,fill=(32,39,33))
    if glare:
        grad=Image.new('RGBA',im.size,(255,255,255,0)); gd=ImageDraw.Draw(grad)
        for x in range(960):
            a=int(175*max(0,1-abs(x-305)/70))
            if a:gd.line((x,0,x,519),fill=(255,255,255,a))
        im=Image.alpha_composite(im.convert('RGBA'),grad).convert('RGB')
    im.save(out/(name+'.png'),optimize=True)
    manifest.append(dict(id=name,kind='synthetic',url='/fixtures/'+name+'.png',text='\n'.join(lines),expected=expect))
(out/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
