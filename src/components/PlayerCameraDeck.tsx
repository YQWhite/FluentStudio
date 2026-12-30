import { identity } from "../hud/identity";
import type { Player, Settings } from "../types";
import { PlayerCamera } from "./PlayerCamera";

// 按选手 ID 保留所有已配置的接收器。切换观战目标时只改变可见画面，复用已建立的连接。
export function PlayerCameraDeck({
  players,
  observed,
  settings,
  avatar,
  showAvatar = true,
  showAvatarBackground = true,
}: {
  players: Player[];
  observed: string;
  settings: Settings;
  avatar: string;
  showAvatar?: boolean;
  showAvatarBackground?: boolean;
}) {
  return (
    <div
      className="camera-deck"
      data-show-avatar={showAvatar}
      data-show-background={showAvatar && showAvatarBackground}
    >
      {showAvatar && (
        <div className="camera-fallback">
          <img className="camera-view-avatar" data-ui-node="focus.avatar" src={avatar} alt="" />
        </div>
      )}
      {players.map((player) => {
        const who = identity(settings, player);
        return who.cameraUrl ? (
          <PlayerCamera
            key={player.id}
            source={who.cameraUrl}
            avatar={who.avatar}
            name={who.name}
            steamId={player.id}
            selected={player.id === observed}
            showAvatar={false}
          />
        ) : null;
      })}
    </div>
  );
}
