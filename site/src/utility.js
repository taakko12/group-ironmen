class Utility {
  constructor() {
    this.tagRegexp = /<[^>]*>/gi;
  }

  callOnInterval(fn, interval, callImmediate = true) {
    if (callImmediate) {
      fn();
    }

    // This will space the calls by at least the interval time from the
    // end of the last call. This allows async methods to do their thing
    // without being called again while the previous one is still working.
    let nextCall = Date.now() + interval;
    return setInterval(
      async () => {
        const now = Date.now();
        if (now >= nextCall && document.visibilityState === "visible") {
          nextCall = Infinity;

          try {
            await fn();
          } catch (error) {
            console.error(error);
          }

          nextCall = Date.now() + interval;
        }
      },
      Math.max(interval / 10, 10),
    );
  }

  formatShortQuantity(quantity) {
    if (quantity >= 1000000000) {
      return Math.floor(quantity / 1000000000) + "B";
    } else if (quantity >= 10000000) {
      return Math.floor(quantity / 1000000) + "M";
    } else if (quantity >= 100000) {
      return Math.floor(quantity / 1000) + "K";
    }
    return quantity;
  }

  formatVeryShortQuantity(quantity) {
    if (quantity >= 1000 && quantity < 100000) {
      return Math.floor(quantity / 1000) + "K";
    }

    return this.formatShortQuantity(quantity);
  }

  removeArticles(str) {
    const articles = ["a", "the", "an"];
    const words = str.split(" ");
    if (words.length <= 1) return str;
    if (articles.includes(words[0].toLowerCase())) {
      return words.splice(1).join(" ");
    }
    return str;
  }

  timeSinceLastUpdate(lastUpdated) {
    lastUpdated = new Date(lastUpdated);
    const now = new Date();
    return now.getTime() - lastUpdated.getTime();
  }

  throttle(fn, interval) {
    let pause = false;

    return () => {
      if (pause) return;
      pause = true;

      setTimeout(() => {
        fn();
        pause = false;
      }, interval);
    };
  }

  setsEqual(a, b) {
    if (!a || !b) return false;
    return a.size === b.size && [...a].every((x) => b.has(x));
  }

  isBitSet(n, offset) {
    const mask = 1 << offset;
    return (n & mask) !== 0;
  }

  average(arr) {
    let sum = 0;
    for (let i = 0; i < arr.length; ++i) {
      sum += arr[i];
    }
    return sum / arr.length;
  }

  removeTags(s) {
    return s?.replace(this.tagRegexp, "");
  }

  // Member colors can be either the built-in hsl() round-robin palette or a
  // user-picked hex color (site/src/edit-member/edit-member.js), so this
  // needs to handle both. Used to soften a line's solid color down to a
  // translucent fill/background shade (graphs) instead of assuming hsl().
  colorWithAlpha(color, alpha) {
    if (color.startsWith("hsl(")) {
      return color.replace("hsl(", "hsla(").replace(")", `, ${alpha})`);
    }
    if (color.startsWith("#") && color.length === 7) {
      const r = parseInt(color.slice(1, 3), 16);
      const g = parseInt(color.slice(3, 5), 16);
      const b = parseInt(color.slice(5, 7), 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    return color;
  }

  // Discord message links are stored/displayed as https://discord.com/... so
  // they're plain readable URLs, but clicking that in a browser just opens
  // discord.com in a new tab instead of the desktop/mobile app. Discord's
  // own discord:// URI scheme is what actually deep-links into the native
  // app, so swap the prefix at render time rather than changing what's
  // stored.
  discordAppLink(messageLink) {
    if (!messageLink) return messageLink;
    return messageLink.replace("https://discord.com/", "discord://-/");
  }
}
const utility = new Utility();

export { utility };
