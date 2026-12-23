# วิธีเอาเว็บแชท AI ขึ้น Render (ทำบนมือถือได้)

## 1. ขอกุญแจ 2 อย่าง (มีแบบฟรี)

**Gemini (สมอง AI)**

1. เข้า https://aistudio.google.com แล้วล็อกอิน Google
2. กด Get API key แล้วสร้างกุญแจ คัดลอกเก็บไว้

**Cloudflare (สร้างรูป)**

1. สมัครที่ https://dash.cloudflare.com
2. เข้าเมนู Workers AI แล้วเลือก Use REST API
3. คัดลอก Account ID และกดสร้าง Workers AI API Token

ผู้สมัครบริการเหล่านี้ต้องมีอายุถึงตามเงื่อนไข (Gemini API กำหนด 18 ปีขึ้นไป) ถ้ายังไม่ถึงให้ผู้ปกครองเป็นเจ้าของบัญชีและดูแลการใช้งาน

## 2. อัปไฟล์ขึ้น GitHub

1. สมัคร https://github.com
2. กด New repository ตั้งชื่อ เลือก Private
3. กด "uploading an existing file"
4. เลือกไฟล์ `server.js` `index.html` `package.json` (ชื่อต้องตรงเป๊ะ)
5. กด Commit changes

## 3. สร้างเว็บใน Render

1. เข้า https://render.com สมัครด้วยบัญชี GitHub
2. กด New แล้วเลือก Web Service แล้วเลือก repository ของคุณ
3. ตั้งค่า
   - Language: Node
   - Build Command: `npm install`
   - Start Command: `node server.js`
   - Instance Type: Free
4. เพิ่ม Environment Variables

| ชื่อ | ค่า |
|---|---|
| `GEMINI_API_KEY` | กุญแจจากข้อ 1 |
| `APP_PASSWORD` | รหัสเข้าเว็บที่ตั้งเอง ยาว 10 ตัวขึ้นไป |
| `CF_ACCOUNT_ID` | Account ID ของ Cloudflare |
| `CF_API_TOKEN` | Token ของ Cloudflare |
| `APP_NAME` | ชื่อเว็บ (ไม่ใส่ก็ได้) |

5. กด Deploy Web Service รอจนขึ้น Live แล้วเปิดลิงก์ `.onrender.com`

## เรื่องที่ควรรู้

- ห้ามใส่กุญแจไว้ในไฟล์ หรือส่งให้คนอื่น ใส่ใน Render เท่านั้น
- Render แบบฟรีจะหลับเมื่อไม่มีคนใช้ 15 นาที เปิดครั้งแรกรอประมาณ 1 นาที
- บริการฟรีมีโควตา ถ้าเต็มต้องรอ
- Google อาจนำข้อความในแบบฟรีไปปรับปรุงบริการ อย่าพิมพ์ข้อมูลลับ
- ประวัติแชทเก็บในเครื่องที่ใช้ ไม่ได้เก็บบนเซิร์ฟเวอร์
- AI ตอบผิดได้ เรื่องสำคัญให้ตรวจสอบอีกครั้ง
- รุ่น AI เปลี่ยนชื่อได้ ถ้าขึ้นว่าไม่พบรุ่น ให้เพิ่มตัวแปร `GEMINI_MODELS` ใส่ชื่อรุ่นใหม่ คั่นด้วยเครื่องหมายจุลภาค
