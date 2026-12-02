import type { SwarmPlugin } from '@swarm-voice/contracts';
import { PolicyViolationError } from '../../infra/errors.js';

export class PluginRegistry {
  private readonly plugins = new Map<string, SwarmPlugin>();

  public constructor(initialPlugins: readonly SwarmPlugin[] = []) {
    for (const plugin of initialPlugins) {
      this.register(plugin);
    }
  }

  public register(plugin: SwarmPlugin): void {
    this.plugins.set(plugin.id, plugin);
  }

  public get(pluginId: string): SwarmPlugin | undefined {
    return this.plugins.get(pluginId);
  }

  public require(pluginId: string): SwarmPlugin {
    const plugin = this.plugins.get(pluginId);
    if (plugin === undefined) {
      throw new PolicyViolationError(`Unknown plugin: ${pluginId}`, {
        plugin_id: pluginId,
      });
    }
    return plugin;
  }

  public list(): readonly SwarmPlugin[] {
    return Array.from(this.plugins.values());
  }
}
