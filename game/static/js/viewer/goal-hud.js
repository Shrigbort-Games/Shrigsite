/* Where a walk will stop: the mark a point-and-click game leaves on the
   ground where you clicked, so the player sees exactly where they will end
   up. Only a walk with an end (game/travel.py's `to`: a double-click, a
   typed "walk to the mill") -- for a place, the spot at its edge the walk
   stops on, not the place's middle. A heading or an exploring walk has no
   end to mark. Gone the moment the walk ends, however it ends. */
import { worldDeltaToScreen } from "./core/camera.js";

export function createGoalHud(container) {
  const mark = container ? document.createElement("div") : null;
  if (mark) {
    mark.className = "travel-goal";
    container.append(mark);
  }

  return {
    hide() {
      if (container) container.hidden = true;
    },
    /* Placed every frame on the ground as drawn (`heightAt`), the same
       projection the other marks on the map use. */
    update({ camera, size, travel, heightAt }) {
      if (!container) return;
      const goal = travel?.kind === "to" ? travel.goal : null;
      if (!goal) {
        container.hidden = true;
        return;
      }
      const [sx, sy] = worldDeltaToScreen(
        camera, goal.x - camera.targetX, goal.y - camera.targetY, heightAt(goal.x, goal.y));
      container.hidden = false;
      mark.style.transform = `translate(${size.width / 2 + sx}px, ${size.height / 2 + sy}px) translate(-50%, -50%)`;
    },
  };
}
