import type { CreateSnapshotter, Render, RenderDiff } from "../contracts.ts";
import { renderDiff as diff, renderPage } from "./render.ts";
import { SessionSnapshotter } from "./session.ts";

export const createSnapshotter: CreateSnapshotter = () => new SessionSnapshotter();

export const render: Render = (state, options) => renderPage(state, options);

export const renderDiff: RenderDiff = (before, after, options) => diff(before, after, options);
