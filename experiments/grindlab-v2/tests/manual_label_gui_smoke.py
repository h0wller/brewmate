"""Explicit desktop smoke test: PYTHONPATH=.:tests xvfb-run -a python tests/manual_label_gui_smoke.py."""
import tkinter as tk
from tkinter import ttk
from unittest.mock import patch
from src import manual_label as ml, annotation_metrics as am
from test_manual_label import package


def main():
    p=package();e=ml.Editor(p,am.digest(p['manifest']));root=ml.build_window(e)
    def walk(w):
        yield w
        for child in w.winfo_children():yield from walk(child)
    def button(text):
        return next(w for w in walk(root) if isinstance(w,ttk.Button) and w.cget('text')==text)
    try:
        root.update();canvas=next(w for w in walk(root) if isinstance(w,tk.Canvas));alias='a'*32
        combo=next(w for w in walk(root) if isinstance(w,ttk.Combobox) and tuple(w.cget('values'))==('1','2','4','8'))
        combo.set('4');combo.event_generate('<<ComboboxSelected>>');root.update()
        for x,y in [(3,4),(5,4),(5,6),(3,6)]:
            canvas.event_generate('<Button-1>',x=4*x+1,y=4*y+1);root.update()
        with patch('tkinter.messagebox.showerror',side_effect=AssertionError('unexpected UI error')):
            button('Finish polygon').invoke();root.update()
            assert e.annotation(alias)['objects'][0]['runs']==[[131,3],[163,3],[195,3]]
            with patch('tkinter.messagebox.askyesno',return_value=True):button('Mark reviewed').invoke();root.update()
            assert e.annotation(alias)['exhaustive']
            button('Next').invoke();root.update()
            with patch('tkinter.messagebox.showerror') as err:button('Export submission').invoke();assert err.called
            with patch('tkinter.messagebox.askyesno',return_value=True):button('Mark reviewed').invoke();root.update()
            assert len(e.export()['annotations'])==2
        print('GUI smoke PASS: native zoom mapping, manual polygon, review, navigation, incomplete export refusal')
    finally:root.destroy()


if __name__=='__main__':main()
