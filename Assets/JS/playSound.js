// assets/js/playSound.js

export function playSound(filename, options) {
  const manager = window.Cinter && window.Cinter.gComponents && window.Cinter.gComponents.SoundManager || window.SoundManagerInstance;
  return manager && typeof manager.play === "function" ? manager.play(filename, options || {}) : null;
}
window.playSound = playSound;
