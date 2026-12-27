import { useState, type ChangeEvent, type CompositionEvent } from 'react';

/** 搜索框的字：输入法还在选字时先不拿去搜（拼音字母搜不到东西，会闪一下「没有匹配」），选定了再搜 */
export function useImeSearch() {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  return {
    query: query.trim(),
    set: (v: string) => {
      setText(v);
      setQuery(v);
    },
    bind: {
      value: text,
      onChange: (e: ChangeEvent<HTMLInputElement>) => {
        setText(e.target.value);
        if (!(e.nativeEvent as InputEvent).isComposing) setQuery(e.target.value);
      },
      onCompositionEnd: (e: CompositionEvent<HTMLInputElement>) => setQuery(e.currentTarget.value),
    },
  };
}
