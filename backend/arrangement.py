"""Continuous Set document v1. Appearance ids are local to one Set."""
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, FiniteFloat, model_validator


class DocumentModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


Beat = Annotated[FiniteFloat, Field(ge=0)]
Knob = Annotated[FiniteFloat, Field(ge=0, le=1)]
Identity = Annotated[int, Field(strict=True, ge=0)]


class Appearance(DocumentModel):
    id: Identity
    track: Identity
    name: str
    artist: str
    bpm: FiniteFloat
    start: Beat
    length: FiniteFloat = Field(gt=0)
    deck: Literal["A", "B", "C", "D"]
    locked: bool = False
    runs: list[tuple[FiniteFloat, FiniteFloat, FiniteFloat, FiniteFloat]]
    fader: list[tuple[Beat, Knob]] = Field(min_length=1)
    filter: list[tuple[Beat, Knob]] = Field(min_length=1)

    trimKnob: Knob = 0.5
    trim: list[tuple[Beat, Knob]] | None = Field(default=None, min_length=1)
    eqLow: list[tuple[Beat, Knob]] | None = Field(default=None, min_length=1)
    eqMid: list[tuple[Beat, Knob]] | None = Field(default=None, min_length=1)
    eqHigh: list[tuple[Beat, Knob]] | None = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def validate_clock(self):
        last = 0.0
        for start, end, _, _ in self.runs:
            if start < last - 1e-5 or end <= start or end > self.length + 1e-5:
                raise ValueError("Invalid source span")
            last = end
        for points in (self.fader, self.filter, self.trim, self.eqLow, self.eqMid, self.eqHigh):
            if points is None:
                continue
            if points[-1][0] > self.length + 1e-5 or any(a[0] > b[0] for a, b in zip(points, points[1:])):
                raise ValueError("Invalid automation order or bounds")
        return self


class Passage(DocumentModel):
    id: str = Field(min_length=1)
    kind: Literal["Routine", "Transition", "Cameo", "Take", "Open"]
    name: str
    members: list[Identity] = Field(min_length=2)
    start: Beat
    end: Beat
    parent: str | None = None


class LinkedBoard(DocumentModel):
    spec: dict
    notes: list[dict]
    starts: list[tuple[Identity, Identity, Beat]]
    tempo: list[tuple[Beat, FiniteFloat]]

    @model_validator(mode="after")
    def validate_board(self):
        if not self.tempo or any(bpm <= 0 for _, bpm in self.tempo):
            raise ValueError("Invalid storyboard clock")
        if not isinstance(self.spec.get("viz"), dict) or not isinstance(self.spec["viz"].get("cues"), list):
            raise ValueError("Missing storyboard cues")
        return self


class Arrangement(DocumentModel):
    storyboard: LinkedBoard | None = None
    version: Literal[1] = 1
    clips: list[Appearance] = Field(min_length=1)
    blocks: list[Passage]
    tempo: list[tuple[Beat, Annotated[FiniteFloat, Field(gt=0, le=300)]]] = Field(min_length=1)
    session_uuid: str | None = None

    @model_validator(mode="after")
    def validate_links(self):
        if self.tempo[0][0] != 0 or any(a[0] >= b[0] for a, b in zip(self.tempo, self.tempo[1:])):
            raise ValueError("Tempo must begin at zero and increase in beat order")
        ids = {c.id for c in self.clips}
        blocks = {b.id: b for b in self.blocks}
        if len(ids) != len(self.clips) or len(blocks) != len(self.blocks):
            raise ValueError("Duplicate appearance or block identity")
        if any(a.start > b.start for a, b in zip(self.clips, self.clips[1:])):
            raise ValueError("Clips must follow performance order")
        for b in self.blocks:
            members = set(b.members)
            if len(members) != len(b.members) or not members <= ids or b.end <= b.start:
                raise ValueError("Invalid block members or bounds")
            if b.kind == "Routine":
                if len(members) < 3 or b.parent is not None:
                    raise ValueError("A Routine needs three appearances and cannot be nested")
            elif len(members) != 2:
                raise ValueError("A pair needs two appearances")
            if b.parent is not None:
                parent = blocks.get(b.parent)
                if not parent or parent.kind != "Routine" or not members.issubset(parent.members):
                    raise ValueError("Invalid Routine membership")
        return self


class ArrangementBase(DocumentModel):
    base_revision: Identity
    draft_token: str | None = Field(default=None, max_length=36)


class SaveDraft(ArrangementBase):
    token: str = Field(min_length=1, max_length=36)
    document: Arrangement | None


class SaveArrangement(ArrangementBase):
    document: Arrangement


class SessionArrangement(DocumentModel):
    name: str = Field(min_length=1, max_length=256)
    document: Arrangement
