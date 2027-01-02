import { useEffect, useState } from "react";

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.matches("input, textarea, select"));

export const useKeyPress = (
  targetKey: KeyboardEvent["key"],
  { ignoreWhileTyping = false }: { ignoreWhileTyping?: boolean } = {}
) => {
  const [keyPressed, setKeyPressed] = useState(false);

  useEffect(() => {
    const downHandler = ({ key, target }: KeyboardEvent) => {
      if (key === targetKey && !(ignoreWhileTyping && isTyping(target))) {
        setKeyPressed(true);
        return;
      }
    };

    const upHandler = ({ key }: KeyboardEvent) => {
      if (key === targetKey) {
        setKeyPressed(false);
        return;
      }
    };

    window.addEventListener("keydown", downHandler);
    window.addEventListener("keyup", upHandler);

    return () => {
      window.removeEventListener("keydown", downHandler);
      window.removeEventListener("keyup", upHandler);
    };
  }, [targetKey, ignoreWhileTyping]);

  return keyPressed;
};
