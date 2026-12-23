import iconv from 'iconv-lite';

export type SupportedEncoding = 'utf-8' | 'gb18030' | 'big5' | 'utf-16le' | 'utf-16be';

// High-frequency Simplified vs Traditional Chinese character sets for GB18030 vs Big5 disambiguation
const SIMPLIFIED_MARKERS = new Set(
  '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严'.split(
    '',
  ),
);

const TRADITIONAL_MARKERS = new Set(
  '這們個說會國學為時來經進著發動產種面後現實現機當點從業開還因對成過實將組見計別論運農指強決戰則處隊給門保治造規熱領導器壓誌增爭濟階術極聯認權收證改清採轉單風網教速帶場車務具萬積議聲報鬥離華確張信馬節話整況溫傳許廣記需研界織裝影算響約歷克構稱準精號維劃選標寫親效查養置層專狀適屬圓調滿縣照參紅細聽鐵價嚴裡麼點與無從愛書氣東長頭邊體點'.split(
    '',
  ),
);

export function normalizeEncodingName(enc: string | undefined): SupportedEncoding | null {
  if (!enc) return null;
  const cleaned = enc.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (cleaned === 'utf8' || cleaned === 'utf-8') return 'utf-8';
  if (cleaned === 'gbk' || cleaned === 'gb2312' || cleaned === 'gb18030') return 'gb18030';
  if (cleaned === 'big5' || cleaned === 'big5-hkscs') return 'big5';
  if (cleaned === 'utf16le' || cleaned === 'utf-16le' || cleaned === 'utf-16') return 'utf-16le';
  if (cleaned === 'utf16be' || cleaned === 'utf-16be') return 'utf-16be';
  return null;
}

function takeSample(buf: Buffer): Buffer {
  const headLen = Math.min(buf.length, 256 * 1024);
  if (buf.length <= 320 * 1024) {
    return buf.subarray(0, headLen);
  }
  const midStart = Math.floor(buf.length / 2);
  const midSlice = buf.subarray(midStart, Math.min(buf.length, midStart + 64 * 1024));
  return Buffer.concat([buf.subarray(0, headLen), midSlice]);
}

function isStrictUtf8(sample: Buffer): boolean {
  // Trim up to 3 trailing bytes in case sample sliced mid multi-byte UTF-8 sequence
  for (let trim = 0; trim <= 3 && sample.length - trim >= 0; trim++) {
    const slice = trim === 0 ? sample : sample.subarray(0, sample.length - trim);
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      const text = decoder.decode(slice);
      // Reject files full of NUL bytes (likely UTF-16 without BOM)
      let nulCount = 0;
      const limit = Math.min(text.length, 4096);
      for (let i = 0; i < limit; i++) {
        if (text.charCodeAt(i) === 0) nulCount++;
      }
      if (limit > 0 && nulCount / limit > 0.05) {
        return false;
      }
      return true;
    } catch {
      // try trimming 1 more trailing byte
    }
  }
  return false;
}

function detectUtf16WithoutBom(sample: Buffer): 'utf-16le' | 'utf-16be' | null {
  const len = Math.min(sample.length, 8192);
  if (len < 16) return null;
  let evenNuls = 0;
  let oddNuls = 0;
  for (let i = 0; i < len; i++) {
    if (sample[i] === 0) {
      if (i % 2 === 0) evenNuls++;
      else oddNuls++;
    }
  }
  const half = len / 2;
  if (oddNuls / half > 0.25 && evenNuls / half < 0.05) return 'utf-16le';
  if (evenNuls / half > 0.25 && oddNuls / half < 0.05) return 'utf-16be';
  return null;
}

function scoreChineseText(text: string, mode: 'gb18030' | 'big5'): number {
  let replacement = 0;
  let cjk = 0;
  let markerHits = 0;
  let weirdControls = 0;
  const markers = mode === 'gb18030' ? SIMPLIFIED_MARKERS : TRADITIONAL_MARKERS;
  const len = Math.min(text.length, 40000);

  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code === 0xfffd) {
      replacement++;
    } else if (code >= 0x4e00 && code <= 0x9fff) {
      cjk++;
      if (markers.has(text[i])) markerHits++;
    } else if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      weirdControls++;
    }
  }

  return markerHits * 4 + cjk * 0.6 - replacement * 25 - weirdControls * 15;
}

export function detectTextEncoding(buf: Buffer): SupportedEncoding {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return 'utf-8';
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return 'utf-16le';
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return 'utf-16be';
  }

  const sample = takeSample(buf);

  const utf16Guess = detectUtf16WithoutBom(sample);
  if (utf16Guess) return utf16Guess;

  if (isStrictUtf8(sample)) {
    return 'utf-8';
  }

  const gbText = iconv.decode(sample, 'gb18030');
  const big5Text = iconv.decode(sample, 'big5');

  const gbScore = scoreChineseText(gbText, 'gb18030');
  const big5Score = scoreChineseText(big5Text, 'big5');

  // Prefer GB18030 unless Big5 clearly wins (since GB18030 covers Simplified + Traditional)
  return big5Score > gbScore + 25 ? 'big5' : 'gb18030';
}

export function decodeBuffer(buf: Buffer, encoding?: string): { text: string; encoding: SupportedEncoding } {
  const chosen = normalizeEncodingName(encoding) ?? detectTextEncoding(buf);
  let text = iconv.decode(buf, chosen);
  // Strip UTF-8 / UTF-16 BOM if present
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  return { text, encoding: chosen };
}
