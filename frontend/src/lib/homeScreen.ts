// On an iPhone or iPad every browser is Safari inside, and Safari deletes what a site kept when nobody opened it for a
// week. Only Invex on the Home Screen is spared, with a storage of its own that no browser sees. So everywhere else on
// such a device nothing may wait to be sent: it would be out of sight, and gone one day.

/** An iPad, and an iPhone that asks for the desktop site, say they are a Mac. But a Mac has no touch screen. */
export const isApple = ({ userAgent, platform, maxTouchPoints }: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>) =>
  /iPhone|iPad|iPod/.test(`${userAgent} ${platform}`) || (platform === 'MacIntel' && maxTouchPoints > 1);

/** In a browser on an iPhone or iPad. False in the app on the Home Screen, and on every other device. */
export const needsHomeScreen = () => isApple(navigator)
  && !(matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true);
