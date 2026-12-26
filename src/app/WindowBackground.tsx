import { memo, useMemo, type CSSProperties } from 'react';
import '../design/window-background.css';

// Keep the wallpaper outside the animated layout and the dialogs' stacking context.
export const WindowBackground = memo(function WindowBackground({ image, brightness, blur, shade }: {
  image: string; brightness: number; blur: number; shade: number;
}) {
  const style = useMemo(() => ({
    '--nx-wallpaper-brightness': `${brightness}%`,
    '--nx-wallpaper-blur': `${blur}px`,
    '--nx-wallpaper-shade': `${image ? shade : 0}%`,
  }) as CSSProperties, [image, brightness, blur, shade]);
  return <div className="nx-window-background" aria-hidden="true" style={style}>
    {image && <img className="nx-wallpaper-image" src={image} alt="" draggable={false}/>}
    <div className="nx-wallpaper-shade"/>
  </div>;
});
