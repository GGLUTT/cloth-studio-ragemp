import { useMemo } from 'react'
import type { RmFormatId } from '@shared/ragemp'

/**
 * Просмотр кода с подсветкой (JS/TS, HTML, CSS, JSON, XML) — токенизатор на регулярных выражениях,
 * без выполнения содержимого. Большие тексты обрезаются вызывающей стороной.
 */

type Tok = { t: 'kw' | 'str' | 'cm' | 'num' | 'tag' | 'attr' | 'prop' | 'punc' | 'txt'; v: string }

const JS_KW = /\b(const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|import|export|from|default|try|catch|finally|throw|typeof|instanceof|in|of|this|null|undefined|true|false|async|await|yield|static|get|set|interface|type|enum|implements|public|private|protected|readonly|as)\b/

function tokenizeJs(src: string): Tok[] {
  const out: Tok[] = []
  const re = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)|([{}()[\];,.<>=+\-*/%!&|?:^~])|(\s+|.)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    if (m[1]) out.push({ t: 'cm', v: m[1] })
    else if (m[2]) out.push({ t: 'str', v: m[2] })
    else if (m[3]) out.push({ t: 'num', v: m[3] })
    else if (m[4]) out.push({ t: JS_KW.test(m[4]) ? 'kw' : 'txt', v: m[4] })
    else if (m[5]) out.push({ t: 'punc', v: m[5] })
    else out.push({ t: 'txt', v: m[6] })
  }
  return out
}

function tokenizeCss(src: string): Tok[] {
  const out: Tok[] = []
  const re = /(\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|([.#]?[A-Za-z_-][\w-]*(?=\s*\{)|@[\w-]+)|([A-Za-z-]+(?=\s*:))|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|s|ms)?\b)|([{}();:,])|(\s+|.)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    if (m[1]) out.push({ t: 'cm', v: m[1] })
    else if (m[2]) out.push({ t: 'str', v: m[2] })
    else if (m[3]) out.push({ t: 'tag', v: m[3] })
    else if (m[4]) out.push({ t: 'prop', v: m[4] })
    else if (m[5]) out.push({ t: 'num', v: m[5] })
    else if (m[6]) out.push({ t: 'punc', v: m[6] })
    else out.push({ t: 'txt', v: m[7] })
  }
  return out
}

function tokenizeHtml(src: string): Tok[] {
  const out: Tok[] = []
  const re = /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][\w:-]*)|(\/?>)|([A-Za-z_:][\w:.-]*)(?=\s*=)|("[^"]*"|'[^']*')|([^<"'=\s]+|\s+|.)/g
  let m: RegExpExecArray | null
  let inTag = false
  while ((m = re.exec(src))) {
    if (m[1]) out.push({ t: 'cm', v: m[1] })
    else if (m[2]) {
      inTag = true
      out.push({ t: 'tag', v: m[2] })
    } else if (m[3]) {
      inTag = false
      out.push({ t: 'tag', v: m[3] })
    } else if (m[4] && inTag) out.push({ t: 'attr', v: m[4] })
    else if (m[5] && inTag) out.push({ t: 'str', v: m[5] })
    else out.push({ t: 'txt', v: m[0] })
  }
  return out
}

function tokenizeJson(src: string): Tok[] {
  const out: Tok[] = []
  const re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(true|false|null)|([{}[\],])|(\s+|.)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    if (m[1]) {
      out.push({ t: m[2] ? 'prop' : 'str', v: m[1] })
      if (m[2]) out.push({ t: 'punc', v: m[2] })
    } else if (m[3]) out.push({ t: 'num', v: m[3] })
    else if (m[4]) out.push({ t: 'kw', v: m[4] })
    else if (m[5]) out.push({ t: 'punc', v: m[5] })
    else out.push({ t: 'txt', v: m[6] })
  }
  return out
}

const CLS: Record<Tok['t'], string> = {
  kw: 'text-violet-300',
  str: 'text-emerald-300',
  cm: 'text-zinc-500 italic',
  num: 'text-amber-300',
  tag: 'text-sky-300',
  attr: 'text-violet-200',
  prop: 'text-sky-200',
  punc: 'text-zinc-400',
  txt: 'text-zinc-200'
}

const MAX_HIGHLIGHT = 200 * 1024

export function CodeView({ text, format, className }: { text: string; format: RmFormatId | string; className?: string }) {
  const tokens = useMemo(() => {
    if (text.length > MAX_HIGHLIGHT) return null
    switch (format) {
      case 'javascript':
      case 'typescript':
        return tokenizeJs(text)
      case 'css':
        return tokenizeCss(text)
      case 'html':
      case 'xml':
      case 'svg':
        return tokenizeHtml(text)
      case 'json':
        return tokenizeJson(text)
      default:
        return null
    }
  }, [text, format])
  const lines = useMemo(() => text.split('\n').length, [text])
  return (
    <div className={className ?? 'min-h-0 flex-1 overflow-auto bg-[#0b0b0d]'}>
      <div className="flex min-w-max font-mono text-[11.5px] leading-[1.55]">
        <div className="sticky left-0 select-none border-r border-line bg-[#0b0b0d] px-2 text-right text-dim">
          {Array.from({ length: lines }, (_, i) => (
            <div key={i}>{i + 1}</div>
          ))}
        </div>
        <pre className="select-text whitespace-pre px-3 text-zinc-200">
          {tokens ? tokens.map((t, i) => (t.t === 'txt' ? t.v : <span key={i} className={CLS[t.t]}>{t.v}</span>)) : text}
        </pre>
      </div>
    </div>
  )
}
