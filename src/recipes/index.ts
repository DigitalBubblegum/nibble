import type { CreateRecipes } from "../contracts.ts";
import { RecipeStore } from "./store.ts";

/** Export: createRecipes */
export const createRecipes: CreateRecipes = (directory) => new RecipeStore(directory);
