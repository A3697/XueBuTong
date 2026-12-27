'use strict';
// Synthetic type-20 layout with the same native shared-answer serialization.
module.exports=function fixture(){
 let questions='';
 for(let parent=0;parent<3;parent++){
  const id=100+parent,count=parent===0?10:9,letters='ABCDEFGHIJ'.slice(0,count);
  const saved=Array.from({length:10},(_,index)=>({name:index+1,content:parent===0&&index===0?'A':''}));
  questions+=`<div class="questionLi singleQuesId" data="${id}"><h3 class="mark_name">Group ${parent+1}: match each statement with the correct paragraph.</h3><input id="answertype${id}" value="20" type="hidden"><input id="answer${id}" value='${JSON.stringify(saved)}' type="hidden"><div class="bTypeWrap" data="${id}"><div class="B-info">Shared paragraph choices</div><div class="stem_answer">`;
  for(const letter of letters)questions+=`<div class="clearfix"><span class="fl">${letter}.</span><div class="p_wid805">Group ${parent+1} paragraph ${letter}: a complete and distinct passage associated only with this group.</div></div>`;
  questions+='</div>';
  for(let index=0;index<10;index++){
   questions+=`<div class="B-answer-ct"><p class="B-tit">(${index+1}) 【单选题】Statement ${parent*10+index+1}?</p><div class="B-answerCon">`;
   for(const letter of letters)questions+=`<span data="${letter}" class="${parent===0&&index===0&&letter==='A'?'check_answer':''}" onclick="chooseMatch(this)">${letter}</span>`;
   questions+='</div></div>';
  }
  questions+='</div></div>';
 }
 return '<!doctype html><meta charset="utf-8"><div id="topicNumberScroll"><div class="topicNumber_checkbox">信息匹配题</div><ul class="topicNumber_list">'+[0,1,2].map(i=>`<li id="answerSheet${100+i}">${i+1}</li>`).join('')+'</ul></div><div id="submitFocus"></div>'+questions+`<script>function chooseMatch(span){const row=span.parentNode,group=span.closest('.bTypeWrap');for(const child of row.children)child.classList.remove('check_answer');span.classList.add('check_answer');const answer=[...group.querySelectorAll('.B-answerCon')].map((node,index)=>({name:index+1,content:node.querySelector('.check_answer')?.getAttribute('data')||''}));document.getElementById('answer'+group.getAttribute('data')).value=JSON.stringify(answer);}</script>`;
};
